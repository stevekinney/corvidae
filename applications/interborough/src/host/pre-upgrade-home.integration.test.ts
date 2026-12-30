/**
 * COR-3223: existing Interborough homes, in the format that existed before the host's eligibility
 * policy (`pre-upgrade-home.test-support.ts`), opened by the current host and again after a
 * restart. Each home is a disposable directory with a saved model selection, a workspace
 * identifier and a session; the providers are loopback servers and the issuer's fake, so nothing
 * here reaches a real provider (every outbound request that is not loopback fails the test).
 *
 * The seeding opens the home once with a real host to give it its session, before any credential
 * is written, so the credentials of every home are the pinned writer's bytes and nobody else's.
 */
import { openBungalow, type Bungalow, type OpenBungalowOptions } from '@lostgradient/bungalow';
import { ANONYMOUS_LOCAL_OWNER } from '@lostgradient/bureau';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { credentialSecretName } from '@lostgradient/model-connections/credential-store';
import {
  CONNECTION_REGISTRY_PROVIDER,
  connectionForChoice,
  signInBindingOf,
} from '@lostgradient/model-connections/sign-in-store';
import { createAgent, stopWhen } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { startLoopbackListener } from '@lostgradient/chatgpt-sign-in/loopback-listener';

import { answerEncryptionKeys } from './answer-encryption.ts';
import { CHATGPT_CONNECTION_ID } from './chatgpt-plan.ts';
import { createHomeCredentials } from './home-credentials.ts';
import { startHost, type Host } from './host.ts';
import {
  ACCOUNT,
  checkSeededHome,
  HOME_IDENTITY,
  HOME_KEY,
  SAVED_MODEL,
  savedAgentFile,
  sealedText,
  secretNameOf,
  SENTINELS,
  STORE_KEYS,
  writeBaseHome,
  writeCredentials,
  type HomeKind,
} from './pre-upgrade-home.test-support.ts';

const THREAD = 'pre-upgrade-session';
const SHARED_HOME = { sharedBetweenInstances: true, personalMachine: false } as const;

type Request = { readonly path: string; readonly authorization: string | null };

type Cleanup = () => unknown;
const cleanups: Cleanup[] = [];
const logged: string[] = [];
const blocked: string[] = [];
let realFetch: typeof fetch;

beforeEach(() => {
  logged.length = 0;
  blocked.length = 0;
  realFetch = globalThis.fetch;
  // Nothing may leave the machine: a request to any host but loopback is recorded and refused.
  const guarded = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.hostname !== '127.0.0.1') {
      blocked.push(url.hostname);
      return Promise.reject(new Error(`A test request left the machine: ${url.hostname}`));
    }
    return realFetch(input, init);
  };
  globalThis.fetch = Object.assign(guarded, { preconnect: realFetch.preconnect });
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const spy = spyOn(console, method).mockImplementation((...values: unknown[]) => {
      logged.push(values.map(String).join(' '));
    });
    cleanups.push(() => spy.mockRestore());
  }
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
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

/** One chat completion, as the API-key endpoint answers a request that did not ask to stream. */
function chatCompletion(text: string) {
  return {
    id: 'completion-1',
    object: 'chat.completion',
    created: 0,
    model: 'gpt-4.1',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

/** The same completion as the chunks of a stream. */
function chatCompletionStream(text: string): string {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'completion-1',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'gpt-4.1',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return `${chunk({ role: 'assistant', content: text }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`;
}

/** A loopback server that answers as a provider and records every request it gets. */
function startProvider(kind: 'plan' | 'key') {
  const requests: Request[] = [];
  const behavior = { refuse: false };
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      requests.push({ path, authorization: request.headers.get('authorization') });
      if (path.endsWith('/models'))
        return Response.json({
          models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }],
        });
      if (behavior.refuse)
        return Response.json({ error: { message: `${kind} refused` } }, { status: 400 });
      if (path.endsWith('/chat/completions'))
        return request.json().then((body: { stream?: boolean }) =>
          body.stream === true
            ? new Response(chatCompletionStream(`Hello from the ${kind}`), {
                headers: { 'content-type': 'text/event-stream' },
              })
            : Response.json(chatCompletion(`Hello from the ${kind}`)),
        );
      return new Response(streamedAnswer(`Hello from the ${kind}`), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  cleanups.push(() => server.stop(true));
  return { requests, behavior, baseURL: `http://127.0.0.1:${server.port}/v1` };
}

type World = Awaited<ReturnType<typeof createWorld>>;

/** Everything one home's tests need: the home, its fake issuer, its two provider servers. */
async function createWorld(kind: HomeKind) {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-pre-upgrade-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const plan = startProvider('plan');
  const key = startProvider('key');
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  const world = {
    kind,
    directory,
    plan,
    key,
    issuer,
    listeners: { started: 0 },
    hosts: [] as Host[],
    /** Where each count stood when the current start began. */
    marks: { issuer: 0, plan: 0, key: 0 },
  };
  await writeBaseHome({ directory, kind, keyEndpointBaseURL: key.baseURL });
  // The session: a real host opens the home, which holds no credential yet, and chats once.
  const seeding = await startAt(world);
  await chat(seeding, THREAD);
  expect(await sessionKept(seeding)).toBe(true);
  await closeHost(world, seeding);
  // The seeding start is the current host's, so what only it records is taken out again: the home
  // the tests open is one an older host left.
  for (const name of await sealedNames(directory)) await rm(join(directory, 'secrets', name));
  expect(await sealedNames(directory)).toEqual([]);
  await writeCredentials(directory, kind);
  if (kind === 'plan-and-key') expect(await checkSeededHome(directory)).toEqual([]);
  return world;
}

/** What the older host recorded when the person chose the plan, under its fixed identifier. */
async function choosePlan(world: World): Promise<void> {
  const selection = {
    selectionId: `${CHATGPT_CONNECTION_ID}:1`,
    connectionId: CHATGPT_CONNECTION_ID,
    mode: 'plan',
    billing: 'plan',
    accountId: ACCOUNT.subject,
    generation: 1,
  };
  await writeFile(
    join(world.directory, 'secrets', secretNameOf('eligibility-state')),
    await sealedText(
      'eligibility-state',
      {
        version: 1,
        generation: 1,
        blocked: {},
        selections: { [CHATGPT_CONNECTION_ID]: selection },
      },
      HOME_KEY,
    ),
    { mode: 0o600 },
  );
}

async function closeHost(world: World, host: Host): Promise<void> {
  await host.close();
  world.hosts.splice(world.hosts.indexOf(host), 1);
}

type StartOptions = {
  readonly capabilities?: Bungalow['capabilities'];
  /** Every write of the connection registry fails, as an interrupted upgrade leaves it. */
  readonly failRegistryWrites?: boolean;
};

/** Starts the current host over the home, with the issuer's fake and the two loopback providers. */
async function startAt(world: World, options: StartOptions = {}): Promise<Host> {
  world.marks = {
    issuer: world.issuer.requests.length,
    plan: world.plan.requests.length,
    key: world.key.requests.length,
  };
  const host = await startHost({
    environment: { INTERBOROUGH_HOME: world.directory },
    port: 0,
    log: () => undefined,
    warn: (message) => logged.push(message),
    ...(options.capabilities === undefined && options.failRegistryWrites !== true
      ? {}
      : {
          openHome: async (openOptions: OpenBungalowOptions): Promise<Bungalow> => {
            const real = await openBungalow({
              ...openOptions,
              environment: { INTERBOROUGH_HOME: world.directory },
            });
            const secrets = real.deploymentSecrets;
            return {
              ...real,
              ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
              ...(options.failRegistryWrites !== true
                ? {}
                : {
                    deploymentSecrets: {
                      ...secrets,
                      read: (name: string) => secrets.read(name),
                      write: (name: string, value: string) =>
                        name === REGISTRY_NAME
                          ? Promise.reject(new Error('interrupted'))
                          : secrets.write(name, value),
                    },
                  }),
            };
          },
        }),
    extraAgents: {
      agents: {
        writer: createAgent({
          name: 'writer',
          generate: async () => ({ content: 'Hello from the session.', toolCalls: [] }),
          stopWhen: stopWhen.noToolCalls(),
        }),
      },
    },
    chatgptPlan: {
      issuerFetch: world.issuer.fetch,
      planBaseURL: world.plan.baseURL,
      wait: () => Promise.resolve(),
      startListener: (listenerOptions) => {
        world.listeners.started += 1;
        return startLoopbackListener(listenerOptions);
      },
    },
  });
  world.hosts.push(host);
  cleanups.push(async () => {
    if (world.hosts.includes(host)) await closeHost(world, host);
  });
  return host;
}

/** One chat turn on `threadId`. With the code agent, `writer`, it is the session of the home. */
async function chat(host: Host, threadId: string, agent = 'writer'): Promise<void> {
  const response = await fetch(new URL(`/bureau/ag-ui/agents/${agent}/run`, host.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      threadId,
      runId: crypto.randomUUID(),
      messages: [{ id: 'user-1', role: 'user', content: 'Hello.' }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  expect(response.status).toBe(200);
  await response.text();
}

/** Whether the home still holds the session it was seeded with. */
async function sessionKept(host: Host): Promise<boolean> {
  const response = await fetch(new URL('/bureau/jsonrpc', host.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.memory.list',
      params: { agentId: 'writer' },
    }),
  });
  const text = await response.text();
  return text.includes(THREAD);
}

type Status = {
  available: boolean;
  reason?: string;
  denied?: string;
  pending: boolean;
  signedIn: boolean;
  planUse?: string;
  email?: string;
  models: Array<{ slug: string }>;
};

async function statusOf(host: Host): Promise<Status> {
  const response = await fetch(new URL('/host/chatgpt', host.url));
  return (await response.json()) as Status;
}

function rowsOf(host: Host, provider: string): string[] {
  return host.bureau.models
    .catalog()
    .descriptors.filter((row) => row.provider === provider)
    .map((row) => `${row.model}:${row.availability}`);
}

async function call(host: Host, selection: { provider: string; model: string }) {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hi');
  return host.generateFor(selection)({ conversation, step: 0, toolbox: createToolbox([]) });
}

/** What a test records of one start of a home: identities, standing and request counts, no credential. */
type Capture = {
  readonly start: string;
  readonly workspaceId: string;
  readonly deploymentId: string;
  readonly available: boolean;
  readonly signedIn: boolean;
  readonly denied: string;
  readonly planUse: string;
  readonly account: string;
  readonly planRows: string[];
  readonly keyRowsAvailable: boolean;
  readonly savedModel: string;
  readonly session: boolean;
  readonly issuerRequests: number;
  readonly planRequests: number;
  readonly keyRequests: number;
};

async function capture(world: World, host: Host, start: string): Promise<Capture> {
  const status = await statusOf(host);
  const agent = await readFile(join(world.directory, 'agents', 'assistant.md'), 'utf8');
  return {
    start,
    workspaceId: host.workspaceId,
    deploymentId: host.deploymentId,
    available: status.available,
    signedIn: status.signedIn,
    denied: status.denied ?? status.reason ?? '-',
    planUse: status.planUse ?? '-',
    account: status.email ?? '-',
    planRows: rowsOf(host, 'chatgpt'),
    keyRowsAvailable: rowsOf(host, 'openai').some((row) => row.endsWith(':available')),
    savedModel: /^model: (.*)$/m.exec(agent)?.[1] ?? '',
    session: await sessionKept(host),
    issuerRequests: world.issuer.requests.length - world.marks.issuer,
    planRequests: world.plan.requests.length - world.marks.plan,
    keyRequests: world.key.requests.length - world.marks.key,
  };
}

/** The table of starts and provider request counts, as a person reads it. */
function tableOf(rows: ReadonlyArray<readonly [string, Capture]>): string {
  const head = '| home | start | signed in | denied | plan rows | key rows | issuer | plan | key |';
  const body = rows.map(
    ([home, c]) =>
      `| ${home} | ${c.start} | ${c.signedIn} | ${c.denied} | ${c.planRows.length} | ${c.keyRowsAvailable ? 'available' : 'unavailable'} | ${c.issuerRequests} | ${c.planRequests} | ${c.keyRequests} |`,
  );
  return [head, ...body].join('\n');
}

/** Every file of the home that holds a credential or a record of one, by relative path. */
async function snapshot(directory: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    const path = relative(directory, join(entry.parentPath, entry.name));
    const owned =
      path.startsWith('secrets/chatgpt-sign-in-') ||
      path.startsWith('secrets/sealed-credential-') ||
      path === 'secrets/openai-api-key' ||
      path === 'secrets/answer-encryption-key' ||
      path === 'configuration.json' ||
      path.startsWith('.managed-secrets/') ||
      path.startsWith('agents/');
    if (entry.isFile() && owned) files.set(path, await readFile(join(directory, path), 'utf8'));
  }
  return files;
}

/** The names of the home's ChatGPT records, bound or not: one name is one record. */
async function recordNames(directory: string): Promise<string[]> {
  const files = await snapshot(directory);
  const names = new Set<string>();
  for (const path of files.keys())
    if (path.startsWith('secrets/chatgpt-sign-in-')) names.add(path.slice('secrets/'.length));
  const bindings = JSON.parse(files.get('configuration.json') ?? '{}').secretBindings ?? {};
  for (const name of Object.keys(bindings))
    if (name.startsWith('chatgpt-sign-in-')) names.add(name);
  return [...names].toSorted();
}

/** The names of the sealed records the current host makes, which sit beside the older ones. */
async function sealedNames(directory: string): Promise<string[]> {
  const names = await readdir(join(directory, 'secrets'));
  return names.filter((name) => name.startsWith('sealed-credential-')).toSorted();
}

/** The name of the sealed record of one raw key of the sign-in workflow, for the home's owner. */
const sealedName = (rawKey: string) =>
  credentialSecretName(signInBindingOf(ANONYMOUS_LOCAL_OWNER, HOME_IDENTITY.workspaceId, rawKey));

/** The name of the connection registry's record. */
const REGISTRY_NAME = credentialSecretName({
  ownerId: ANONYMOUS_LOCAL_OWNER,
  workspaceId: HOME_IDENTITY.workspaceId,
  provider: CONNECTION_REGISTRY_PROVIDER,
  connectionId: 'registry',
});

/** The connections the registry of a closed home names, read with the home's own keys. */
async function registeredConnections(directory: string) {
  const bungalow = await openBungalow({
    name: 'interborough',
    environment: { INTERBOROUGH_HOME: directory },
  });
  const { registry } = createHomeCredentials({
    bungalow,
    keys: await answerEncryptionKeys(bungalow),
    ownerId: ANONYMOUS_LOCAL_OWNER,
    audience: bungalow.deploymentId,
  });
  const connections = await registry.list();
  bungalow.close();
  return connections;
}

/** Connects or disconnects the openai key through the host's own route. */
async function changeKey(host: Host, method: 'PUT' | 'DELETE', body: object = {}): Promise<void> {
  const listed = await fetch(new URL('/host/providers', host.url));
  const snapshot = await listed.json();
  const answer = await fetch(new URL('/host/providers/openai', host.url), {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...body,
      operationId: `key-${method}-${Bun.randomUUIDv7()}`,
      expectedRevision: (snapshot as { configurationRevision: string | null })
        .configurationRevision,
    }),
  });
  expect(answer.status).toBe(200);
}

/** The files added to the home since `before`, after asserting that none of those changed. */
async function addedSince(directory: string, before: ReadonlyMap<string, string>) {
  const after = await snapshot(directory);
  for (const [path, text] of before) expect(after.get(path)).toBe(text);
  return [...after.keys()].filter((path) => !before.has(path));
}

const PRE_UPGRADE_RECORDS = [STORE_KEYS.pointer, STORE_KEYS.host, STORE_KEYS.account]
  .map(secretNameOf)
  .toSorted();

/** Starts a sign-in on the host and plays the browser, reauthorizing the account the home holds. */
async function signInAgain(host: Host, world: World): Promise<void> {
  const started = await fetch(new URL('/host/chatgpt/sign-in', host.url), { method: 'POST' });
  expect(started.status).toBe(200);
  const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
  const url = new URL(authorizationUrl);
  expect(url.searchParams.get('client_id')).toBe(ACCOUNT.clientId);
  const query = world.issuer.authorize(url, { subject: ACCOUNT.subject });
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  const callback = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
  expect(callback.status).toBe(200);
  await waitUntil(async () => {
    const status = await statusOf(host);
    return !status.pending;
  });
  await waitUntil(() => rowsOf(host, 'chatgpt').some((row) => row.endsWith(':available')));
}

const NO_ONE: Pick<Capture, 'signedIn' | 'denied' | 'planUse' | 'account'> = {
  signedIn: false,
  denied: '-',
  planUse: '-',
  account: '-',
};

describe('a home with a granted plan and an API key', () => {
  test('opens, and opens again after two restarts, with its identities, its session and its model, and contacts no provider', async () => {
    const world = await createWorld('plan-and-key');
    const before = await snapshot(world.directory);
    const resolved: unknown[] = [];
    const first = await startAt(world);
    const one = await capture(world, first, 'first');
    resolved.push(await first.connectionForChoice(SAVED_MODEL['plan-and-key']));
    await closeHost(world, first);
    const registryAfterFirst = await readFile(
      join(world.directory, 'secrets', REGISTRY_NAME),
      'utf8',
    );
    const second = await startAt(world);
    const two = await capture(world, second, 'restart');
    resolved.push(await second.connectionForChoice(SAVED_MODEL['plan-and-key']));
    await closeHost(world, second);
    const third = await startAt(world);
    const three = await capture(world, third, 'second restart');
    resolved.push(await third.connectionForChoice(SAVED_MODEL['plan-and-key']));

    expect(resolved[0]).toMatchObject({ provider: 'chatgpt', kind: 'plan' });
    expect(resolved).toEqual(Array.from({ length: 3 }, () => resolved[0]));
    for (const seen of [one, two, three]) {
      expect(seen).toMatchObject({
        workspaceId: HOME_IDENTITY.workspaceId,
        deploymentId: HOME_IDENTITY.deploymentId,
        available: true,
        savedModel: SAVED_MODEL['plan-and-key'],
        session: true,
        issuerRequests: 0,
        planRequests: 0,
        keyRequests: 0,
        // A home signed in before the policy has no selection: the plan is held, not used.
        signedIn: false,
        denied: 'selection',
        planUse: 'granted',
        account: ACCOUNT.email,
        planRows: [],
        keyRowsAvailable: true,
      });
    }
    expect(blocked).toEqual([]);
    // Opening reads the older records and rewrites none: every file there was is byte for byte
    // what it was. The one record the host adds is the registry's, and a restart leaves it as it
    // was: one connection, not two.
    expect(await addedSince(world.directory, before)).toEqual([`secrets/${REGISTRY_NAME}`]);
    expect(await recordNames(world.directory)).toEqual(PRE_UPGRADE_RECORDS);
    expect(await sealedNames(world.directory)).toEqual([REGISTRY_NAME]);
    expect(await readFile(join(world.directory, 'secrets', REGISTRY_NAME), 'utf8')).toBe(
      registryAfterFirst,
    );
    expect(
      tableOf([
        ['plan and key', one],
        ['plan and key', two],
        ['plan and key', three],
      ]),
    ).toBe(
      [
        '| home | start | signed in | denied | plan rows | key rows | issuer | plan | key |',
        '| plan and key | first | false | selection | 0 | available | 0 | 0 | 0 |',
        '| plan and key | restart | false | selection | 0 | available | 0 | 0 | 0 |',
        '| plan and key | second restart | false | selection | 0 | available | 0 | 0 | 0 |',
      ].join('\n'),
    );
  });

  test('keeps a saved plan selection across the upgrade and two restarts, on the connection the registry names', async () => {
    const world = await createWorld('plan-and-key');
    await choosePlan(world);
    const resolved: unknown[] = [];
    const captures: Capture[] = [];
    const sealed: string[][] = [];
    const emptied: boolean[] = [];

    for (const start of ['first', 'restart', 'second restart']) {
      const host = await startAt(world);
      await waitUntil(() => rowsOf(host, 'chatgpt').some((row) => row.endsWith(':available')));
      captures.push(await capture(world, host, start));
      resolved.push(await host.connectionForChoice(SAVED_MODEL['plan-and-key']));
      const reply = await call(host, { provider: 'chatgpt', model: 'gpt-5' });
      expect(JSON.stringify(reply)).toContain('Hello from the plan');
      await closeHost(world, host);
      sealed.push(await sealedNames(world.directory));
      for (const storeKey of [STORE_KEYS.pointer, STORE_KEYS.account, 'eligibility-state'])
        emptied.push(
          (await readFile(join(world.directory, 'secrets', secretNameOf(storeKey)), 'utf8')) === '',
        );
    }

    // A home whose plan was already chosen writes the registry, the model list and the list's
    // non-secret revision label (COR-3257) on its first open: no credential record, so every older
    // record is as the older host left it.
    expect(sealed[0]).toEqual(
      [
        REGISTRY_NAME,
        sealedName('chatgpt-plan-catalog'),
        sealedName('chatgpt-plan-revision'),
      ].toSorted(),
    );
    expect(sealed).toHaveLength(3);
    expect(new Set(sealed.map((names) => names.join())).size).toBe(1);
    expect(emptied).toEqual(Array.from({ length: 9 }, () => false));
    for (const seen of captures)
      expect(seen).toMatchObject({ signedIn: true, denied: '-', issuerRequests: 0, session: true });
    expect(resolved).toEqual(Array.from({ length: 3 }, () => resolved[0]));
    expect((resolved[0] as { id: string }).id).toStartWith('connection-');
    for (const request of world.plan.requests)
      expect(request.authorization).toBe(`Bearer ${SENTINELS.accessToken}`);
    expect(world.key.requests).toEqual([]);
  });

  test('leaves every agent file as it was, and each agent asks the connection it asked before (COR-3670)', async () => {
    const world = await createWorld('plan-and-key');
    await choosePlan(world);
    // Written by hand, with a comment and a key no build knows, and by an older build's editor.
    const files = {
      'keyed.md': '---\n# By hand.\nmodel: "openai/gpt-4.1"\nteam: billing\n---\nAnswer.\n',
      'listed.md':
        '---\nname: Listed\nmodel: openai/gpt-4.1\nmodels:\n  - openai/gpt-4.1\n---\nAnswer.\n',
    };
    for (const [name, text] of Object.entries(files))
      await writeFile(join(world.directory, 'agents', name), text);
    const before = await snapshot(world.directory);
    expect([...before.keys()].filter((path) => path.startsWith('agents/')).toSorted()).toEqual([
      'agents/assistant.md',
      'agents/keyed.md',
      'agents/listed.md',
    ]);

    for (const start of ['first', 'restart']) {
      const host = await startAt(world);
      await waitUntil(() => rowsOf(host, 'chatgpt').some((row) => row.endsWith(':available')));
      const askedBy = async (agent: string) => {
        const [plan, key] = [world.plan.requests.length, world.key.requests.length];
        await chat(host, `${start}-${agent}`, agent);
        const answered = (requests: readonly Request[]) =>
          requests.filter(({ path }) => !path.endsWith('/models')).length;
        return {
          plan: answered(world.plan.requests.slice(plan)),
          key: answered(world.key.requests.slice(key)),
        };
      };
      expect(await askedBy('assistant'), start).toEqual({ plan: 1, key: 0 });
      expect(await askedBy('keyed'), start).toEqual({ plan: 0, key: 1 });
      expect(await askedBy('listed'), start).toEqual({ plan: 0, key: 1 });
      await closeHost(world, host);
      const after = await snapshot(world.directory);
      for (const [path, text] of before)
        if (path.startsWith('agents/')) expect(after.get(path), path).toBe(text);
    }
  });

  test('uses the plan ahead of the saved key once the person has chosen it again, on the same account', async () => {
    const world = await createWorld('plan-and-key');
    await closeHost(world, await startAt(world));
    const host = await startAt(world);
    const exported = await snapshot(world.directory);

    await signInAgain(host, world);
    const after = await capture(world, host, 'signed in again');
    const reply = await call(host, { provider: 'chatgpt', model: 'gpt-5' });

    expect(JSON.stringify(reply)).toContain('Hello from the plan');
    expect(after).toMatchObject({
      workspaceId: HOME_IDENTITY.workspaceId,
      signedIn: true,
      denied: '-',
      planUse: 'granted',
      account: ACCOUNT.email,
      planRows: ['gpt-5:available'],
      session: true,
    });
    // The plan listed and answered, under the token the sign-in issued, never the saved one.
    expect(world.plan.requests.map((request) => request.path.split('/').at(-1))).toEqual([
      'models',
      'responses',
    ]);
    for (const request of world.plan.requests)
      expect(request.authorization).toMatch(/^Bearer access-token-/);
    expect(world.key.requests).toEqual([]);
    // The same account, not a second one: no new registration, one record per name, plus the
    // host's own record of the choice.
    // The older tokens are gone: each record a sealed one superseded is emptied, so an older build
    // reads no account. The host record, which nothing superseded, is byte for byte what it was.
    expect(await recordNames(world.directory)).toEqual(PRE_UPGRADE_RECORDS);
    for (const storeKey of [STORE_KEYS.pointer, STORE_KEYS.account])
      expect(await readFile(join(world.directory, 'secrets', secretNameOf(storeKey)), 'utf8')).toBe(
        '',
      );
    const hostName = secretNameOf(STORE_KEYS.host);
    expect(await readFile(join(world.directory, 'secrets', hostName), 'utf8')).toBe(
      exported.get(`secrets/${hostName}`) ?? '',
    );
    expect(await sealedNames(world.directory)).toEqual(
      [
        REGISTRY_NAME,
        sealedName('chatgpt-account'),
        sealedName(ACCOUNT.clientId),
        sealedName('eligibility-state'),
        sealedName('chatgpt-plan-catalog'),
        sealedName('chatgpt-plan-revision'),
      ].toSorted(),
    );
    expect(world.issuer.requestsTo('/api/accounts/oauth/token')).toHaveLength(1);
    expect(exported.has('secrets/openai-api-key')).toBe(true);

    // A restart opens it and adds no record. A home with one person has no sharing record.
    const sealed = await sealedNames(world.directory);
    await closeHost(world, host);
    const restarted = await startAt(world);
    expect(await statusOf(restarted)).toMatchObject({ signedIn: true });
    await closeHost(world, restarted);
    expect(await sealedNames(world.directory)).toEqual(sealed);
    expect(blocked).toEqual([]);
  });

  test('an upgrade whose registry writes are interrupted still starts, and completes on the next start with one connection each', async () => {
    const world = await createWorld('plan-and-key');
    const warnings = logged.length;
    const interrupted = await startAt(world, { failRegistryWrites: true });
    await signInAgain(interrupted, world);
    expect(await sealedNames(world.directory)).not.toContain(REGISTRY_NAME);
    await closeHost(world, interrupted);
    const said = logged.slice(warnings).join('\n');
    expect(said).toContain('The connection of "openai" could not be recorded');
    for (const secret of [SENTINELS.apiKey, SENTINELS.accessToken, SENTINELS.refreshToken])
      expect(said).not.toContain(secret);

    const again = await startAt(world);
    // The selection made without a registry is under the identifier the registry derives.
    const status = await statusOf(again);
    expect(status.signedIn).toBe(true);
    await closeHost(world, again);
    const connections = await registeredConnections(world.directory);
    expect(connections.map((entry) => `${entry.provider}:${entry.kind}`).toSorted()).toEqual([
      'chatgpt:plan',
      'openai:api-key',
    ]);
    expect(connectionForChoice(connections, SAVED_MODEL['plan-and-key'])?.kind).toBe('plan');
    expect(world.key.requests).toEqual([]);
  });

  test('sends no key request when the plan refuses, and refuses the next call before it reaches the plan', async () => {
    const world = await createWorld('plan-and-key');
    const host = await startAt(world);
    await signInAgain(host, world);
    world.plan.behavior.refuse = true;
    const requestsBefore = world.plan.requests.length;

    const first = await rejectionOf(call(host, { provider: 'chatgpt', model: 'gpt-5' }));
    expect(first).toBeDefined();
    expect(world.plan.requests.length - requestsBefore).toBe(1);
    await waitUntil(() => rowsOf(host, 'chatgpt').every((row) => row.endsWith(':unavailable')));
    const second = await rejectionOf(call(host, { provider: 'chatgpt', model: 'gpt-5' }));

    expect(second).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'selection' });
    expect(world.plan.requests.length - requestsBefore).toBe(1);
    expect(world.key.requests).toEqual([]);
    const status = await statusOf(host);
    expect(status.signedIn).toBe(false);
  });

  test('signs out the saved credential: the issuer revokes it, nothing is sent to the plan or the key, and a restart stays signed out', async () => {
    const world = await createWorld('plan-and-key');
    const host = await startAt(world);

    const out = await fetch(new URL('/host/chatgpt', host.url), { method: 'DELETE' });

    expect(out.status).toBe(200);
    expect(await out.json()).toEqual({ revocation: 'confirmed', clearedLocally: true });
    expect(world.issuer.revokedTokens).toEqual([SENTINELS.refreshToken]);
    await closeHost(world, host);
    const again = await startAt(world);
    const seen = await capture(world, again, 'after sign-out');
    expect(seen).toMatchObject({ signedIn: false, planRows: [], session: true });
    expect(await rejectionOf(call(again, { provider: 'chatgpt', model: 'gpt-5' }))).toBeDefined();
    expect(world.plan.requests).toEqual([]);
    expect(world.key.requests).toEqual([]);
    expect(await recordNames(world.directory)).toEqual(expect.arrayContaining(PRE_UPGRADE_RECORDS));
  });

  test('leaves no credential in the home’s answers, its diagnostics, its logs or its files', async () => {
    const world = await createWorld('plan-and-key');
    const host = await startAt(world);
    await signInAgain(host, world);
    await call(host, { provider: 'chatgpt', model: 'gpt-5' });
    const captures = [await capture(world, host, 'signed in again')];

    const answers = [
      JSON.stringify(await statusOf(host)),
      JSON.stringify(host.bureau.models.catalog()),
      JSON.stringify(host.diagnostics()),
      JSON.stringify(captures),
      ...logged,
    ];
    const files = [...(await snapshot(world.directory))].filter(
      ([path]) => path !== 'secrets/openai-api-key',
    );
    const credentials = [
      SENTINELS.accessToken,
      SENTINELS.refreshToken,
      SENTINELS.idToken,
      SENTINELS.apiKey,
      ...world.issuer.issuedTokens,
    ];
    for (const secret of credentials) {
      for (const text of answers) expect(text).not.toContain(secret);
      for (const [path, text] of files) expect(`${path}\n${text}`).not.toContain(secret);
    }
    // The key's own file is the key in the plain, by the format of a saved key.
    const onDisk = await snapshot(world.directory);
    expect(onDisk.get('secrets/openai-api-key')).toBe(SENTINELS.apiKey);
  });
});

describe('a home whose plan credential cannot be opened', () => {
  test('offers no plan, sends nothing to any provider, rewrites nothing, and keeps its identities across a restart', async () => {
    const world = await createWorld('inaccessible');
    const before = await snapshot(world.directory);
    const first = await startAt(world);
    const one = await capture(world, first, 'first');
    await closeHost(world, first);
    const second = await startAt(world);
    const two = await capture(world, second, 'restart');

    for (const seen of [one, two]) {
      expect(seen).toMatchObject({
        workspaceId: HOME_IDENTITY.workspaceId,
        available: true,
        session: true,
        savedModel: SAVED_MODEL.inaccessible,
        ...NO_ONE,
        planRows: [],
        issuerRequests: 0,
        planRequests: 0,
        keyRequests: 0,
      });
    }
    expect(await rejectionOf(call(second, { provider: 'chatgpt', model: 'gpt-5' }))).toBeDefined();
    expect(world.plan.requests).toEqual([]);
    expect(world.key.requests).toEqual([]);
    expect(await addedSince(world.directory, before)).toEqual([`secrets/${REGISTRY_NAME}`]);
    for (const [, text] of await snapshot(world.directory))
      expect(text).not.toContain(SENTINELS.accessToken);
    expect(blocked).toEqual([]);
  });
});

describe('the agents a home saved before a file could name who pays (COR-3265)', () => {
  test('each name the same connection after two restarts, and no file is rewritten', async () => {
    const world = await createWorld('plan-and-key');
    const models = [SAVED_MODEL['plan-and-key'], SAVED_MODEL['key-only']];
    const codex = `codex/gpt-5\ncodex:\n  workingDirectory: ${tmpdir()}`;
    for (const [name, model] of [
      ['planned.md', models[0]],
      ['keyed.md', models[1]],
      ['codex.md', codex],
    ] as const) {
      const text = `---\nmodel: ${model}\n---\nAn agent this home saved.\n`;
      await writeFile(join(world.directory, 'agents', name), text);
    }
    const agents = async () =>
      [...(await snapshot(world.directory))].filter(([path]) => path.startsWith('agents/'));
    const before = await agents();
    expect(before.map(([path]) => path).toSorted()).toEqual([
      'agents/assistant.md',
      'agents/codex.md',
      'agents/keyed.md',
      'agents/planned.md',
    ]);

    const named: unknown[] = [];
    for (let starts = 0; starts < 3; starts += 1) {
      const host = await startAt(world);
      named.push(await Promise.all(models.map((model) => host.connectionForChoice(model))));
      await closeHost(world, host);
      // The Codex agent, which names no connection by its model, stays unnamed too.
      expect(await agents()).toEqual(before);
    }

    expect(named[0]).toMatchObject([
      { provider: 'chatgpt', kind: 'plan', id: expect.stringMatching(/^connection-/) },
      { provider: 'openai', kind: 'api-key', id: expect.stringMatching(/^connection-/) },
    ]);
    expect(named).toEqual([named[0], named[0], named[0]]);
    expect(blocked).toEqual([]);
  });
});

describe('a home with an API key alone', () => {
  test('keeps using its key across two restarts, and never asks the plan or the issuer', async () => {
    const world = await createWorld('key-only');
    const captures: Capture[] = [];
    const registries: string[] = [];
    const resolved: unknown[] = [];
    for (const start of ['first', 'restart', 'second restart']) {
      const host = await startAt(world);
      const reply = await call(host, { provider: 'openai', model: 'gpt-4.1' });
      captures.push(await capture(world, host, start));
      expect(JSON.stringify(reply)).toContain('Hello from the key');
      resolved.push(await host.connectionForChoice(SAVED_MODEL['key-only']));
      expect(await host.connectionForChoice(SAVED_MODEL['plan-and-key'])).toBeUndefined();
      await closeHost(world, host);
      registries.push(await readFile(join(world.directory, 'secrets', REGISTRY_NAME), 'utf8'));
    }

    for (const seen of captures) {
      expect(seen).toMatchObject({
        workspaceId: HOME_IDENTITY.workspaceId,
        session: true,
        savedModel: SAVED_MODEL['key-only'],
        ...NO_ONE,
        planRows: [],
        keyRowsAvailable: true,
        issuerRequests: 0,
        planRequests: 0,
        keyRequests: 1,
      });
    }
    expect(world.key.requests.map((request) => request.authorization)).toEqual(
      Array.from({ length: 3 }, () => `Bearer ${SENTINELS.apiKey}`),
    );
    expect(world.plan.requests).toEqual([]);
    expect(await recordNames(world.directory)).toEqual([]);
    // The key keeps its own secret. The host adds the registry, whose bytes a restart leaves
    // alone (the same connections, none twice), and Codex's one selection of the key (COR-3257).
    expect(registries).toHaveLength(3);
    expect(new Set(registries).size).toBe(1);
    expect(await sealedNames(world.directory)).toEqual(
      [REGISTRY_NAME, sealedName('eligibility-state')].toSorted(),
    );
    const connections = await registeredConnections(world.directory);
    // A home that never signed in holds no plan connection.
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      provider: 'openai',
      kind: 'api-key',
      reference: 'openai-api-key',
    });
    expect(resolved).toEqual(Array.from({ length: 3 }, () => connections[0]));
    expect(blocked).toEqual([]);
  });

  test('loses its connection with its key, stays without one across a restart, and has it again at once', async () => {
    const world = await createWorld('key-only');
    const first = await startAt(world);
    const connected = await first.connectionForChoice(SAVED_MODEL['key-only']);
    expect(connected?.id).toStartWith('connection-');

    await changeKey(first, 'DELETE');
    await closeHost(world, first);
    expect(await registeredConnections(world.directory)).toEqual([]);

    const second = await startAt(world);
    expect(await second.connectionForChoice(SAVED_MODEL['key-only'])).toBeUndefined();
    await closeHost(world, second);
    expect(await registeredConnections(world.directory)).toEqual([]);

    // No restart and no question asked of the host: connecting the key registers it by itself.
    const third = await startAt(world);
    await changeKey(third, 'PUT', { apiKey: SENTINELS.apiKey });
    await closeHost(world, third);
    expect(await registeredConnections(world.directory)).toEqual([connected!]);
  });
});

describe('a home with no provider', () => {
  test('stays usable across two restarts: its session survives, a sign-in can start, and nothing is requested', async () => {
    const world = await createWorld('empty');
    const first = await startAt(world);
    const one = await capture(world, first, 'first');
    await chat(first, 'second-session');
    await closeHost(world, first);
    const second = await startAt(world);
    const two = await capture(world, second, 'restart');
    await closeHost(world, second);
    const third = await startAt(world);
    const three = await capture(world, third, 'second restart');
    expect(await third.connectionForChoice(SAVED_MODEL.empty)).toBeUndefined();
    const started = await fetch(new URL('/host/chatgpt/sign-in', third.url), { method: 'POST' });

    for (const seen of [one, two, three]) {
      expect(seen).toMatchObject({
        workspaceId: HOME_IDENTITY.workspaceId,
        session: true,
        savedModel: SAVED_MODEL.empty,
        ...NO_ONE,
        planRows: [],
        keyRowsAvailable: false,
        planRequests: 0,
        keyRequests: 0,
        issuerRequests: 0,
      });
    }
    expect(started.status).toBe(200);
    expect(world.listeners.started).toBe(1);
    expect(world.plan.requests).toEqual([]);
    expect(world.key.requests).toEqual([]);
    expect(blocked).toEqual([]);
    // A home that never signed in and holds no key has no connection at all.
    await closeHost(world, third);
    expect(await registeredConnections(world.directory)).toEqual([]);
  });
});

describe('a remote home', () => {
  test('refuses local sign-in and sign-out without a listener, a request or a write, on both starts', async () => {
    const world = await createWorld('plan-and-key');
    const before = await snapshot(world.directory);
    const sealedBefore = await sealedNames(world.directory);
    const captures: Capture[] = [];
    for (const start of ['first', 'restart']) {
      const host = await startAt(world, { capabilities: SHARED_HOME });
      captures.push(await capture(world, host, start));
      const signIn = await fetch(new URL('/host/chatgpt/sign-in', host.url), { method: 'POST' });
      expect(signIn.status).toBe(403);
      expect(await signIn.json()).toMatchObject({ reason: 'deployment' });
      const signOut = await fetch(new URL('/host/chatgpt', host.url), { method: 'DELETE' });
      expect(signOut.status).toBe(403);
      expect(await signOut.json()).toMatchObject({ reason: 'deployment' });
      await closeHost(world, host);
    }

    for (const seen of captures) {
      expect(seen).toMatchObject({
        workspaceId: HOME_IDENTITY.workspaceId,
        available: false,
        denied: 'deployment',
        signedIn: false,
        planRows: [],
        session: true,
        issuerRequests: 0,
        planRequests: 0,
        keyRequests: 0,
      });
    }
    expect(world.listeners.started).toBe(0);
    expect(world.issuer.requests).toEqual([]);
    expect(await snapshot(world.directory)).toEqual(before);
    expect(await sealedNames(world.directory)).toEqual(sealedBefore);
    expect(savedAgentFile('plan-and-key')).toBe(before.get('agents/assistant.md') ?? '');
  });
});
