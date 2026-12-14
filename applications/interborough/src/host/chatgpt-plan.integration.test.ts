/**
 * COR-3127 AC9: the ChatGPT plan over real servers. Two hosts, one after the other, on one real
 * home directory: the first signs in through the loopback listener, generates through the
 * OpenAI SDK against a plan endpoint that is a real HTTP server, and renews; it closes, and the
 * second is still signed in, then signs out. The issuer is the package's fake behind an injected
 * `fetch`, because its address is fixed by the sign-in flow.
 */
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { afterEach, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost, type Host } from './host.ts';

const MINUTE = 60_000;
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

/** Every file under `directory`, as text, but for the database. */
async function filesUnder(directory: string): Promise<string[]> {
  const texts: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name.startsWith('database')) continue;
    texts.push(await readFile(join(entry.parentPath, entry.name), 'utf8').catch(() => ''));
  }
  return texts;
}

test('signs in through the listener, generates and renews, survives a host restart, and signs out', async () => {
  // The plan endpoint: a real server that records the token each request carried.
  const planRequests: Array<{ path: string; authorization: string | null }> = [];
  const planEndpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      planRequests.push({ path, authorization: request.headers.get('authorization') });
      if (path.endsWith('/models'))
        return Response.json({
          models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }],
        });
      return new Response(streamedAnswer('Hello from the plan'), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  servers.push(planEndpoint);
  const planBaseURL = `http://127.0.0.1:${planEndpoint.port}/v1`;

  // Time passes by this offset, so a token can come into its renewal window.
  const clock = { skew: 0 };
  const now = () => Date.now() + clock.skew;
  const issuer = await createFakeIssuer({ now });
  const home = await mkdtemp(join(tmpdir(), 'interborough-chatgpt-'));
  homes.push(home);
  const startAt = async (): Promise<Host> => {
    const host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      chatgptPlan: {
        issuerFetch: issuer.fetch,
        planBaseURL,
        now,
        wait: () => Promise.resolve(),
      },
    });
    hosts.push(host);
    return host;
  };
  const status = async (host: Host) => {
    const response = await fetch(new URL('/host/chatgpt', host.url));
    return (await response.json()) as {
      available: boolean;
      signedIn: boolean;
      pending: boolean;
      models: Array<{ slug: string; displayName: string }>;
    };
  };
  const signedInNow = async (host: Host): Promise<boolean> => {
    const current = await status(host);
    return current.signedIn;
  };
  const rows = (host: Host) =>
    host.bureau.models.catalog().descriptors.filter((row) => row.provider === 'chatgpt');
  const call = (host: Host) => {
    const conversation = new Conversation();
    conversation.appendUserMessage('Hi');
    return host.generateFor({ provider: 'chatgpt', model: 'gpt-5' })({
      conversation,
      step: 0,
      toolbox: createToolbox([]),
    });
  };
  const bearers = () =>
    planRequests
      .filter((request) => request.path.endsWith('/responses'))
      .map((r) => r.authorization);
  const answers: string[] = [];

  // First host: nobody is signed in, so no model is offered and nothing is asked of the issuer.
  const first = await startAt();
  expect(await status(first)).toMatchObject({ available: true, signedIn: false, pending: false });
  expect(rows(first)).toEqual([]);
  expect(issuer.requests).toEqual([]);

  // Sign in: the route starts the listener, the browser reaches it.
  const started = await fetch(new URL('/host/chatgpt/sign-in', first.url), { method: 'POST' });
  expect(started.status).toBe(200);
  const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
  const url = new URL(authorizationUrl);
  const query = issuer.authorize(url);
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  const callback = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
  expect(callback.status).toBe(200);
  // The route answers signed in once the account is saved; the list and the rows come after it.
  await waitUntil(() => rows(first).some((row) => row.availability === 'available'));
  // The attempt is forgotten once the sign-in has finished everything it does.
  await waitUntil(async () => {
    const current = await status(first);
    return !current.pending;
  });
  const signedInStatus = await status(first);
  answers.push(JSON.stringify(signedInStatus));
  expect(signedInStatus).toMatchObject({ signedIn: true, pending: false });
  expect(signedInStatus.models).toEqual([{ slug: 'gpt-5', displayName: 'GPT-5' }]);
  expect(rows(first).map((row) => row.availability)).toEqual(['available']);

  // A generate carries the stored token; once the token is in its window, the renewed one.
  const reply = await call(first);
  expect(JSON.stringify(reply)).toContain('Hello from the plan');
  clock.skew += 56 * MINUTE;
  await call(first);
  const [firstToken, renewedToken] = bearers();
  expect(firstToken).toMatch(/^Bearer access-token-/);
  expect(renewedToken).not.toBe(firstToken);
  expect(
    issuer
      .requestsTo('/oauth/token')
      .filter((request) => request.form.get('grant_type') === 'refresh_token'),
  ).toHaveLength(1);

  // The host closes. A new host on the home is still signed in, and offers the model at start.
  await first.close();
  hosts.splice(hosts.indexOf(first), 1);
  const second = await startAt();
  expect(await status(second)).toMatchObject({ signedIn: true, pending: false });
  expect(rows(second).map((row) => row.availability)).toEqual(['available']);
  await call(second);
  expect(bearers().at(-1)).toBe(renewedToken);

  // Sign out: the issuer is told, the rows go unavailable, and the next call is refused.
  const out = await fetch(new URL('/host/chatgpt', second.url), { method: 'DELETE' });
  expect(out.status).toBe(200);
  const outcome = await out.text();
  expect(JSON.parse(outcome)).toEqual({ revocation: 'confirmed', clearedLocally: true });
  answers.push(outcome);
  expect(issuer.revokedTokens).toHaveLength(1);
  await waitUntil(async () => !(await signedInNow(second)));
  await waitUntil(() => rows(second).every((row) => row.availability === 'unavailable'));
  const refused = await call(second).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refused).toMatchObject({ kind: 'token-unavailable' });

  // No answer, and no file of the home, holds a token the issuer issued.
  const texts = [...answers, ...(await filesUnder(home))];
  for (const secret of issuer.issuedTokens) {
    for (const text of texts) expect(text).not.toContain(secret);
  }
});
