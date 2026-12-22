/**
 * COR-3221: the eligibility policy as `startHost` wires it. The unit tests build the policy by
 * hand; these start the real host over a real home, with a plan endpoint that counts every request
 * and the issuer's fake, and drive a real generate through whatever the host built. A host that
 * stopped passing the policy, or derived its environment from the wrong fact, fails here.
 */
import { openBungalow, type Bungalow, type OpenBungalowOptions } from '@lostgradient/bungalow';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';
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
  return { host, issuer, planRequests, responses, answers, call };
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
    const started = await fetch(new URL('/host/chatgpt/sign-in', host.url), { method: 'POST' });
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const url = new URL(authorizationUrl);
    const query = issuer.authorize(url);
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    const callback = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
    expect(callback.status).toBe(200);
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
