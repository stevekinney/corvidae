/**
 * COR-3221: the eligibility policy as `startHost` wires it. The unit tests build the policy by
 * hand; these start the real host over a real home, with a plan endpoint that counts every request
 * and the issuer's fake, and drive a real generate through whatever the host built. A host that
 * stopped passing the policy, or derived its environment from the wrong fact, fails here.
 */
import { openBungalow, type Bungalow, type OpenBungalowOptions } from '@lostgradient/bungalow';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as codexProcess from './codex-process.ts';
import { startHost, type Host } from './host.ts';

const homes: string[] = [];
const hosts: Host[] = [];
const servers: Array<{ stop(force?: boolean): unknown }> = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const server of servers.splice(0)) await server.stop(true);
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** The events of one streamed answer, as server-sent events. */
function streamedAnswer(text: string): string {
  const item = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  const events = [
    { type: 'response.output_text.delta', delta: text },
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

const SHARED = { sharedBetweenInstances: true, personalMachine: false } as const;

/**
 * Starts the host on a real local home that reports `capabilities`: a hosted home that still has a
 * writable local store, which is exactly what credential location alone cannot tell apart.
 */
async function setup(capabilities?: Bungalow['capabilities']) {
  const planRequests: string[] = [];
  const answers = { fail: false };
  const planEndpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      planRequests.push(path);
      if (path.endsWith('/models'))
        return Response.json({
          models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }],
        });
      if (answers.fail) return Response.json({ error: { message: 'refused' } }, { status: 400 });
      return new Response(streamedAnswer('Hello from the plan'), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  servers.push(planEndpoint);
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  const home = await mkdtemp(join(tmpdir(), 'interborough-chatgpt-wiring-'));
  homes.push(home);
  const buildDirectory = await mkdtemp(join(tmpdir(), 'interborough-chatgpt-wiring-build-'));
  homes.push(buildDirectory);
  await mkdir(join(buildDirectory, 'assets'));
  await writeFile(join(buildDirectory, 'index.html'), '<!doctype html><div id="app"></div>');
  const host = await startHost({
    environment: { INTERBOROUGH_HOME: home },
    port: 0,
    buildDirectory,
    log: () => undefined,
    ...(capabilities === undefined
      ? {}
      : {
          openHome: async (options: OpenBungalowOptions): Promise<Bungalow> => {
            const real = await openBungalow({
              ...options,
              environment: { INTERBOROUGH_HOME: home },
            });
            return { ...real, capabilities };
          },
        }),
    chatgptPlan: {
      issuerFetch: issuer.fetch,
      planBaseURL: `http://127.0.0.1:${planEndpoint.port}/v1`,
      now: () => Date.now(),
      wait: () => Promise.resolve(),
    },
  });
  hosts.push(host);
  const call = (generate: ReturnType<Host['generateFor']>) => {
    const conversation = new Conversation();
    conversation.appendUserMessage('Hi');
    return generate({ conversation, step: 0, toolbox: createToolbox([]) });
  };
  const responses = () => planRequests.filter((path) => path.endsWith('/responses'));
  return { host, home, issuer, planRequests, responses, answers, call };
}

/** Signs `host` in with ChatGPT through the issuer's fake. */
async function signIn(host: Host, issuer: Awaited<ReturnType<typeof createFakeIssuer>>) {
  const started = await fetch(new URL('/host/chatgpt/sign-in', host.url), { method: 'POST' });
  expect(started.status).toBe(200);
  const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
  const url = new URL(authorizationUrl);
  const query = issuer.authorize(url);
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  const callback = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
  expect(callback.status).toBe(200);
}

describe('a hosted home that can still keep a local credential', () => {
  test('is refused as deployment: no listener, no sign-in, no request to the issuer or the plan', async () => {
    const { host, issuer, planRequests } = await setup(SHARED);

    const status = await fetch(new URL('/host/chatgpt', host.url));
    expect(await status.json()).toMatchObject({ available: false, reason: 'deployment' });
    const started = await fetch(new URL('/host/chatgpt/sign-in', host.url), { method: 'POST' });
    expect(started.status).toBe(403);
    expect(await started.json()).toMatchObject({ reason: 'deployment' });
    const signedOut = await fetch(new URL('/host/chatgpt', host.url), { method: 'DELETE' });
    expect(signedOut.status).toBe(403);
    expect(await signedOut.json()).toMatchObject({ reason: 'deployment' });
    const listed = await fetch(new URL('/bureau/jsonrpc', host.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'interborough.connections.list',
        params: {},
      }),
    });
    expect(await listed.json()).toMatchObject({ result: { connections: [] } });
    const rows = host.bureau.models
      .catalog()
      .descriptors.filter((row) => row.provider === 'chatgpt');
    expect(rows).toEqual([]);
    expect(issuer.requests).toEqual([]);
    expect(planRequests).toEqual([]);
  });
});

describe('a local home', () => {
  test('a removed entitlement between listing and dispatch stops the call with no request and no key', async () => {
    const { host, issuer, responses, answers, call } = await setup();
    await signIn(host, issuer);
    const rows = () =>
      host.bureau.models.catalog().descriptors.filter((row) => row.provider === 'chatgpt');
    await waitUntil(() => rows().some((row) => row.availability === 'available'));

    // Discovered: the model is listed and a call through the host reaches the plan.
    const generate = host.generateFor({ provider: 'chatgpt', model: 'gpt-5' });
    await call(generate);
    expect(responses()).toHaveLength(1);

    // The entitlement goes: the plan refuses the next call, and that failure is recorded durably.
    answers.fail = true;
    await rejectionOf(call(generate));
    expect(responses()).toHaveLength(2);
    answers.fail = false;

    // Dispatching again with the function discovered earlier makes no request, and no key is tried.
    const refused = await rejectionOf(call(generate));
    expect(refused).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'selection' });
    expect(responses()).toHaveLength(2);
    await waitUntil(() => rows().every((row) => row.availability === 'unavailable'));
    const status = await fetch(new URL('/host/chatgpt', host.url));
    expect(await status.json()).toMatchObject({ signedIn: false });
  });
});

/** COR-3265: what each Codex agent says after a change, with nothing asked of Settings or Codex. */
describe('who pays for the Codex agents', () => {
  const spies: Array<{ mockRestore(): void }> = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  /** An agent's file, naming who pays for it or no one. */
  const agentFile = (workingDirectory: string, billing?: string) =>
    [
      '---',
      'name: Codex agent',
      'model: codex/gpt-5',
      'codex:',
      `  workingDirectory: ${workingDirectory}`,
      ...(billing === undefined ? [] : [`  billing: ${billing}`]),
      '---',
      'Work.',
      '',
    ].join('\n');

  test('follows a sign-in, a sign-out, and a key added or removed', async () => {
    // No Codex process: the version it would answer, and a client that lists one model.
    spies.push(
      spyOn(codexProcess, 'executableVersion').mockResolvedValue(PINNED_CODEX_VERSION),
      spyOn(codexProcess, 'startCodexClient').mockResolvedValue({
        listModels: async () => ({
          data: [{ model: 'gpt-5', displayName: 'GPT-5', hidden: false }],
          nextCursor: null,
        }),
        close: async () => undefined,
        closed: Promise.resolve(),
      } as unknown as Awaited<ReturnType<typeof codexProcess.startCodexClient>>),
    );
    const realFetch = globalThis.fetch;
    const answering = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.startsWith('https://api.openai.com')
        ? Response.json({ object: 'list', data: [{ id: 'gpt-4.1', object: 'model' }] })
        : realFetch(input, init);
    };
    spies.push(
      spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(answering, { preconnect: realFetch.preconnect }),
      ),
    );
    const { host, home, issuer } = await setup();
    const installed = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin');
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, 'codex'), '', { mode: 0o755 });
    await mkdir(join(home, 'agents'), { recursive: true });
    await writeFile(join(home, 'agents', 'open.md'), agentFile(home));
    await writeFile(join(home, 'agents', 'planned.md'), agentFile(home, 'plan'));
    await writeFile(join(home, 'agents', 'keyed.md'), agentFile(home, 'api-key'));
    await host.bureau.agents.refresh();

    const ask = async (method: string, params: object) => {
      const answered = await fetch(new URL('/bureau/jsonrpc', host.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const { result } = (await answered.json()) as { result: Record<string, unknown> };
      return result;
    };
    const ids = ['open', 'planned', 'keyed'];
    /** The agents that can run, by the listing and by each one's own detail. */
    const ready = async () => {
      const { agents } = (await ask('bureau.agents.definitions.list', {})) as {
        agents: { id: string; state: string }[];
      };
      const listed = ids.filter((id) => agents.find((agent) => agent.id === id)?.state === 'ready');
      const detailed: string[] = [];
      for (const id of ids) {
        const detail = await ask('bureau.agents.definitions.get', { id });
        if (detail['state'] === 'ready') detailed.push(id);
      }
      return { listed, detailed };
    };
    const become = async (expected: string[], name: string) => {
      const wanted = JSON.stringify({ listed: expected, detailed: expected });
      await waitUntil(async () => JSON.stringify(await ready()) === wanted, { message: name });
    };
    const changeKey = async (method: 'PUT' | 'DELETE') => {
      const listed = await fetch(new URL('/host/providers', host.url));
      const { configurationRevision } = (await listed.json()) as {
        configurationRevision: string | null;
      };
      const answered = await fetch(new URL('/host/providers/openai', host.url), {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(method === 'PUT' ? { apiKey: 'sk-test-made-up' } : {}),
          operationId: crypto.randomUUID(),
          expectedRevision: configurationRevision,
        }),
      });
      expect(answered.status).toBe(200);
    };
    const signOut = async () => {
      const answered = await fetch(new URL('/host/chatgpt', host.url), { method: 'DELETE' });
      expect(answered.status).toBeLessThan(300);
    };

    await become([], 'no account');
    await signIn(host, issuer);
    await become(['open', 'planned'], 'signed in');
    await changeKey('PUT');
    await become(['open', 'planned'], 'a key added beside the plan');
    await signOut();
    await become(['open', 'keyed'], 'signed out, with a key');
    await changeKey('DELETE');
    await become([], 'the key removed');
    await changeKey('PUT');
    await become(['open', 'keyed'], 'a key added');
    await signIn(host, issuer);
    await become(['open', 'planned'], 'signed in beside a key');
  });
});
