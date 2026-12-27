/**
 * COR-3127 AC3 to AC6 and AC8: the host's ChatGPT plan end to end, but for the processes: the
 * package's fake issuer, a real loopback listener, an injected streaming client that records each
 * `Authorization` header, and the real provider manager over an in-memory home. Every call goes
 * through `generateFor`, because that is where a signed-out model is refused.
 */
import { resolveProviderGenerate } from '@lostgradient/bureau';
import {
  ChatgptSignInError,
  createChatgptSignIn,
  hostRecordKey,
} from '@lostgradient/chatgpt-sign-in';
import { startLoopbackListener } from '@lostgradient/chatgpt-sign-in/loopback-listener';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import {
  chatgptEligibility,
  createCredentialEligibilityStore,
  type HostWorkload,
} from '@lostgradient/host-eligibility';
import { callBound } from '@lostgradient/host-eligibility/testing';
import {
  isOpenAIPlanError,
  openaiProvider,
  openAIResponsesRows,
  openAIRows,
} from '@lostgradient/operative-openai';
import type { GenerateContext } from '@lostgradient/operative/provider-kit';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ProviderFailure } from '@lostgradient/model-connections';
import {
  createSealedCredentialStore,
  credentialKeyOf,
  credentialSecretName,
} from '@lostgradient/model-connections/credential-store';
import { createFakeRecordStore } from '@lostgradient/model-connections/credential-store/testing';
import {
  createConnectionRegistry,
  signInBindingOf,
} from '@lostgradient/model-connections/sign-in-store';
import { chatgptRunFailure } from '../lib/chatgpt-run-failure.ts';
import {
  CHATGPT_CONNECTION_ID,
  chatgptFailureRecords,
  ChatgptOlderRecordError,
  createChatgptPlan,
  type ChatgptPlanOptions,
} from './chatgpt-plan.ts';
import { chatgptRoutes } from './chatgpt-routes.ts';
import { installedConnections } from './codex-connections.test-support.ts';
import { createCodexHost } from './codex-host.ts';
import * as codexProcess from './codex-process.ts';
import { createHostConnections } from './connection-host.ts';
import { homeCredentialsOver, TEST_OWNER } from './home-credentials.test-support.ts';
import { PLAN_CONNECTION_SOURCE } from './home-credentials.ts';
import { createProviderManager } from './provider-manager.ts';
import { memoryHome } from './tool-source-memory-home.test-support.ts';

/** The store key of the account pointer, spelled out: the persisted key is pinned here. */
const CHATGPT_ACCOUNT_KEY = 'chatgpt-account';
const START = Date.UTC(2026, 11, 12, 12, 0, 0);
const MINUTE = 60_000;
const PLAN_MODELS = [
  { slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' },
  { slug: 'gpt-5-mini', display_name: 'GPT-5 mini', visibility: 'list' },
  { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hide' },
];

function context(extra: Partial<GenerateContext> = {}): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hi');
  return { conversation, step: 0, toolbox: createToolbox([]), ...extra };
}

/** The events of one answer the plan endpoint streams. */
function answer(text: string) {
  const item = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  const response = {
    id: 'response-1',
    status: 'completed',
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  return [
    { type: 'response.output_text.delta', delta: text },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ];
}

/** What the plan endpoint answers: the events of a stream, or the whole response. */
function answered(text: string, stream: boolean): Response {
  const events = answer(text);
  if (stream) {
    const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    return new Response(body.join(''), { headers: { 'content-type': 'text/event-stream' } });
  }
  return Response.json(events.at(-1)?.response);
}

/** Every string an error and its cause chain expose. */
function serialize(error: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  let current: unknown = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    parts.push(String((current as { stack?: unknown }).stack));
    for (const name of Object.getOwnPropertyNames(current)) {
      parts.push(JSON.stringify((current as Record<string, unknown>)[name]) ?? '');
    }
    current = (current as { cause?: unknown }).cause;
  }
  return parts.join('\n');
}

type HomeSignInStore = ReturnType<typeof homeCredentialsOver>['signInStore'];

/**
 * One-shot barriers on the store's reads: the value is read, then its answer waits, so a test
 * decides what happens between an operation reading a record and acting on it.
 */
function readBarriers() {
  type Barrier = {
    skip: number;
    readonly reached: PromiseWithResolvers<void>;
    readonly answer: PromiseWithResolvers<void>;
  };
  const armed = new Map<string, Barrier>();
  const counts = new Map<string, number>();
  const broken = new Set<string>();
  return {
    /** Every later read of `key` fails. */
    breakReads(key: string): void {
      broken.add(key);
    },
    wrapStore: (inner: HomeSignInStore): HomeSignInStore => ({
      ...inner,
      read: async (key) => {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (broken.has(key)) throw new Error('the record cannot be read');
        const value = await inner.read(key);
        const barrier = armed.get(key);
        if (barrier === undefined) return value;
        if (barrier.skip > 0) {
          barrier.skip -= 1;
          return value;
        }
        armed.delete(key);
        barrier.reached.resolve();
        await barrier.answer.promise;
        return value;
      },
    }),
    /** Holds the next read of `key`, after letting `skip` of them through. */
    hold(key: string, skip = 0) {
      const barrier: Barrier = {
        skip,
        reached: Promise.withResolvers<void>(),
        answer: Promise.withResolvers<void>(),
      };
      armed.set(key, barrier);
      return {
        reached: barrier.reached.promise,
        release: () => barrier.answer.resolve(),
        fail: () => barrier.answer.reject(new Error('the record cannot be read')),
      };
    },
    count: (key: string) => counts.get(key) ?? 0,
  };
}

/**
 * Looks at shared state while the next read of `key` is made, which is after whatever the
 * operation published before it. Nothing waits for that read, so one never made samples nothing.
 */
function sampleAtNextRead<Value>(
  reads: ReturnType<typeof readBarriers>,
  key: string,
  sample: () => Value,
): Value[] {
  const samples: Value[] = [];
  const next = reads.hold(key);
  void next.reached.then(() => {
    samples.push(sample());
    next.release();
  });
  return samples;
}

/** A removal of older records that a test can hold, to stop a sign-out after its transition. */
function heldRemoval() {
  let armed:
    | { readonly reached: PromiseWithResolvers<void>; readonly done: PromiseWithResolvers<void> }
    | undefined;
  return {
    async remove() {
      const held = armed;
      armed = undefined;
      held?.reached.resolve();
      await held?.done.promise;
    },
    hold() {
      const held = {
        reached: Promise.withResolvers<void>(),
        done: Promise.withResolvers<void>(),
      };
      armed = held;
      return { reached: held.reached.promise, release: () => held.done.resolve() };
    },
  };
}

/** Runs `then` once, just after the next write of `key` lands. */
function writeHooks() {
  const hooks = new Map<string, () => void>();
  return {
    after(key: string, then: () => void): void {
      hooks.set(key, then);
    },
    wrapStore: (inner: HomeSignInStore): HomeSignInStore => ({
      ...inner,
      write: async (key, value, expected) => {
        const written = await inner.write(key, value, expected);
        const then = hooks.get(key);
        hooks.delete(key);
        then?.();
        return written;
      },
    }),
  };
}

/**
 * Codex over a plan, with its executable present and the start of its client replaced: `started`
 * records the billing of every client that would have run.
 */
function codexOver(plan: Parameters<typeof createCodexHost>[0]['plan']) {
  const started: string[] = [];
  const spies = [
    spyOn(codexProcess, 'executableVersion').mockResolvedValue(PINNED_CODEX_VERSION),
    spyOn(codexProcess, 'startCodexClient').mockImplementation(async (configuration) => {
      started.push(configuration.credential?.kind ?? 'none');
      throw new Error('no client runs in this test');
    }),
  ];
  codexSpies.push(...spies);
  const home = mkdtempSync(join(tmpdir(), 'interborough-codex-plan-'));
  codexHomes.push(home);
  const installed = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin');
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'codex'), '', { mode: 0o755 });
  const codex = createCodexHost({
    home,
    enabled: () => true,
    plan,
    readOpenAIKey: async () => 'sk-fixture-api-key',
    connections: installedConnections(),
    bureau: () => undefined,
  });
  return { codex, started };
}

const codexSpies: Array<{ mockRestore(): void }> = [];
const codexHomes: string[] = [];
afterEach(() => {
  for (const spy of codexSpies.splice(0)) spy.mockRestore();
  for (const home of codexHomes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A status read that two credential changes overtake, the second still being reported. */
async function overtakenTwice<Answer>(
  h: Awaited<ReturnType<typeof createHarness>>,
  reads: ReturnType<typeof readBarriers>,
  removal: ReturnType<typeof heldRemoval>,
  ask: () => Promise<Answer>,
): Promise<{ answer: Answer; readsAfter: number; signedOut: Promise<unknown>; finish(): void }> {
  await h.signInThroughBrowser();
  await h.plan.signOut();
  const first = reads.hold(CHATGPT_ACCOUNT_KEY);
  const stale = ask();
  await first.reached;
  await h.signInThroughBrowser();
  const second = reads.hold(CREDENTIAL_KEY);
  first.release();
  expect(
    await Promise.race([
      second.reached.then(() => 'read again'),
      stale.then(() => 'answered from the first read'),
    ]),
  ).toBe('read again');
  const removing = removal.hold();
  const signedOut = h.plan.signOut();
  await removing.reached;
  const before = reads.count(CHATGPT_ACCOUNT_KEY);
  second.release();
  const answer = await stale;
  return {
    answer,
    readsAfter: reads.count(CHATGPT_ACCOUNT_KEY) - before,
    signedOut,
    finish: removing.release,
  };
}

const newModel = { slug: 'gpt-6', display_name: 'GPT-6', visibility: 'list' };
const ELIGIBILITY_KEY = 'eligibility-state';
/** The fake issuer's first client, under whose key the credential is saved. */
const CREDENTIAL_KEY = 'issued-client-1';

const harnesses: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

type HarnessOptions = {
  /** Builds the plan under the host's eligibility policy (COR-3221), over the same store. */
  readonly policy?: {
    readonly localCredentialStorage?: boolean;
    readonly workload?: (runId: string | undefined) => Promise<HostWorkload>;
  };
  readonly modelListSignal?: () => AbortSignal;
  /** The models the plan lists. */
  readonly models?: ReadonlyArray<{ slug: string; display_name: string; visibility: string }>;
  /** The host's removal of older records, which a sign-out calls and reports. */
  readonly removeSupersededRecords?: () => Promise<void>;
  /** Wraps the credential store, to make a write fail the way a test says. */
  readonly wrapStore?: (store: HomeSignInStore) => HomeSignInStore;
  /** The connection gate's answer for a call, and its record of a sign-in (COR-3235). */
  readonly mayUse?: (runId: string | undefined) => Promise<boolean>;
  readonly onSignedIn?: ChatgptPlanOptions['onSignedIn'];
};

async function createHarness(options: HarnessOptions = {}) {
  const clock = { time: START };
  const now = () => clock.time;
  const home = memoryHome('local');
  const keys = { current: await generateEncryptionKey() };
  const issuer = await createFakeIssuer({ now });
  const logged: string[] = [];
  const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    spyOn(console, method).mockImplementation((...values: unknown[]) => {
      logged.push(values.map(String).join(' '));
    }),
  );

  // The sign-in package keeps a pending attempt in the store: the verifier is seen here.
  const verifiers: string[] = [];
  const baseStore = homeCredentialsOver(home, keys, now).signInStore;
  const recording = {
    ...baseStore,
    savePending: (state: string, value: unknown, expiresAt: number) => {
      const verifier = (value as { verifier?: unknown }).verifier;
      if (typeof verifier === 'string') verifiers.push(verifier);
      return baseStore.savePending(state, value, expiresAt);
    },
  };
  const store = options.wrapStore === undefined ? recording : options.wrapStore(recording);

  const client = {
    calls: [] as Array<{ authorization: string | undefined; params: Record<string, unknown> }>,
    failure: undefined as unknown,
    gate: undefined as Promise<void> | undefined,
  };
  /** The plan's Responses endpoint: records what it was sent, then answers or refuses. */
  async function answerResponses(init: RequestInit | undefined): Promise<Response> {
    const params = JSON.parse(typeof init?.body === 'string' ? init.body : '') as Record<
      string,
      unknown
    >;
    client.calls.push({
      authorization: new Headers(init?.headers).get('authorization') ?? undefined,
      params,
    });
    if (client.gate !== undefined) await client.gate;
    if (client.failure !== undefined) {
      const { status, code } = client.failure as { status?: number; code?: string };
      if (status === undefined) throw client.failure;
      return Response.json({ error: { message: 'refused', code } }, { status });
    }
    return answered('Hello', params['stream'] === true);
  }
  const modelRequests: Array<string | undefined> = [];
  /** What the plan's list answers now: a test changes it to play the vendor changing its list. */
  const listed = { models: [...(options.models ?? PLAN_MODELS)] };
  /** Holds the plan's list of models, so a test can act while a refresh waits for its answer. */
  const listing: { gate: Promise<void> | undefined } = { gate: undefined };
  const lifetime = Promise.withResolvers<void>();
  const listeners: Array<Awaited<ReturnType<typeof startLoopbackListener>>> = [];
  const listenerClosures: string[] = [];
  const makePlan = (planStore = store, policy = options.policy ?? {}) =>
    createChatgptPlan({
      available: true,
      store: planStore,
      ...(options.removeSupersededRecords === undefined
        ? {}
        : { removeSupersededRecords: options.removeSupersededRecords }),
      ...(policy.workload === undefined ? {} : { workload: policy.workload }),
      ...(options.mayUse === undefined ? {} : { mayUse: options.mayUse }),
      ...(options.onSignedIn === undefined ? {} : { onSignedIn: options.onSignedIn }),
      eligibility: (binding, use) =>
        chatgptEligibility(
          {
            environment: (policy.localCredentialStorage ?? true) ? 'user-installation' : undefined,
            localCredentialStorage: policy.localCredentialStorage ?? true,
            principal: 'host-owner',
            workspace: 'deployment-1',
            deployment: 'deployment-1',
            state: createCredentialEligibilityStore(planStore),
            ...chatgptFailureRecords(use),
          },
          binding,
          CHATGPT_CONNECTION_ID,
        ),
      issuerFetch: issuer.fetch,
      ...(options.modelListSignal === undefined
        ? {}
        : { modelListSignal: options.modelListSignal }),
      planFetch: async (input, init) => {
        if (input.endsWith('/responses')) return answerResponses(init);
        modelRequests.push(new Headers(init?.headers).get('authorization') ?? undefined);
        // The list a request was asked for is the one it answers, whenever it is released.
        const answered = [...listed.models];
        // A held list waits once: the requests after it are answered at once.
        const held = listing.gate;
        listing.gate = undefined;
        if (held !== undefined) await held;
        return Response.json({ models: answered });
      },
      now,
      wait: () => Promise.resolve(),
      startListener: async (listenerOptions) => {
        const listener = await startLoopbackListener({
          ...listenerOptions,
          wait: () => lifetime.promise,
        });
        listeners.push(listener);
        listener.callback.catch((error: unknown) => {
          if (error instanceof ChatgptSignInError) listenerClosures.push(error.code);
        });
        return listener;
      },
    });
  const plan = makePlan();

  // An API-key endpoint that must never be reached: it counts every request it gets.
  const apiKeyRequests: string[] = [];
  const apiKeyEndpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      apiKeyRequests.push(request.url);
      return new Response('{}', { status: 500 });
    },
  });
  home.state.secrets.set('openai-api-key', 'sk-fixture-api-key-not-for-the-plan');

  const replaced: number[] = [];
  const warnings: string[] = [];
  function makeManager(source: typeof plan) {
    const manager = createProviderManager({
      bungalow: home.bungalow,
      warn: (message) => warnings.push(message),
      resolveProviderGenerate,
      hostProviders: () => source.hostProviders(),
    });
    manager.attach(async () => {
      replaced.push(replaced.length + 1);
      return replaced.length;
    });
    source.attach(() => manager.reload());
    return manager;
  }
  const manager = makeManager(plan);
  await manager.adopt([
    {
      plugin: 'openai',
      name: 'openai',
      definition: openaiProvider,
      configuration: { baseURL: `http://127.0.0.1:${apiKeyEndpoint.port}/v1` },
      rows: openAIRows(),
      secretKey: 'openai-api-key',
    },
  ]);

  /** Plays the browser: the callback of an authorization URL, delivered to its listener. */
  async function browser(
    authorizationUrl: string,
    subject?: string,
  ): Promise<{ status: number; code: string }> {
    const url = new URL(authorizationUrl);
    const query = issuer.authorize(url, subject === undefined ? {} : { subject });
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    const response = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
    return { status: response.status, code: query.get('code') ?? '' };
  }

  const codes: string[] = [];
  /** A sign-in, start to finish, through the real listener. */
  async function signInThroughBrowser(): Promise<void> {
    const { authorizationUrl } = await plan.startSignIn();
    const delivered = await browser(authorizationUrl);
    codes.push(delivered.code);
    await plan.idle();
  }

  /** What the saved store holds under `key`, without its revision. */
  async function valueOf(key: string): Promise<unknown> {
    const stored = await store.read(key);
    return stored?.value;
  }
  async function pending(source: Pick<typeof plan, 'status'> = plan): Promise<boolean> {
    const status = await source.status();
    return status.pending;
  }
  async function signedIn(): Promise<boolean> {
    const status = await plan.status();
    return status.signedIn;
  }

  const chatgptRows = () => manager.current().rows.filter((row) => row.provider === 'chatgpt');
  const generate = (model = 'gpt-5') => manager.generateFor({ provider: 'chatgpt', model });
  async function storedToken(): Promise<string> {
    const pointer = (await valueOf(CHATGPT_ACCOUNT_KEY)) as { clientId: string };
    const record = (await valueOf(pointer.clientId)) as { tokens: { accessToken: string } };
    return record.tokens.accessToken;
  }
  async function failure(call: Promise<unknown>): Promise<unknown> {
    try {
      await call;
    } catch (error) {
      return error;
    }
    throw new Error('expected the call to fail');
  }

  /** No token, authorization code or verifier is in anything this test could observe. */
  function expectNoSecrets(...observed: unknown[]): void {
    const secrets = [...issuer.issuedTokens, ...codes, ...verifiers, 'sk-fixture-api-key'];
    const texts = [
      ...logged,
      ...warnings,
      ...observed.map((value) =>
        value instanceof Error ? serialize(value) : JSON.stringify(value),
      ),
      // Sealed at rest: the stored text names none of them either.
      home.state.configuration ?? '',
      ...home.state.versions.values(),
      // Every record the host wrote. The API key's own secret is the key, by its format.
      ...[...home.state.secrets]
        .filter(([name]) => name !== 'openai-api-key')
        .map(([, value]) => value),
    ];
    for (const secret of secrets) {
      for (const text of texts) expect(text).not.toContain(secret);
    }
  }

  const harness = {
    clock,
    home,
    keys,
    issuer,
    store,
    plan,
    manager,
    client,
    modelRequests,
    lifetime,
    listeners,
    listenerClosures,
    apiKeyRequests,
    replaced,
    makePlan,
    makeManager,
    browser,
    signInThroughBrowser,
    chatgptRows,
    generate,
    storedToken,
    valueOf,
    pending,
    signedIn,
    failure,
    expectNoSecrets,
    listed,
    listing,
    warnings,
    async close() {
      await plan.close();
      await apiKeyEndpoint.stop(true);
      for (const spy of consoleSpies) spy.mockRestore();
    },
  };
  harnesses.push(harness);
  return harness;
}

describe('signing in (AC3)', () => {
  test('sign-in completes: pointer and credential saved, list fetched, rows available, signed in', async () => {
    const h = await createHarness();
    expect(h.chatgptRows()).toHaveLength(0);

    await h.signInThroughBrowser();

    expect(await h.valueOf(CHATGPT_ACCOUNT_KEY)).toEqual({
      version: 1,
      clientId: 'issued-client-1',
    });
    // The list is the host's own record beside the account's, never part of the pointer.
    expect(await h.valueOf('chatgpt-plan-catalog')).toEqual({
      version: 1,
      subject: 'subject-issued-client-1',
      freshness: new Date(h.clock.time).toISOString(),
      models: [
        { slug: 'gpt-5', displayName: 'GPT-5' },
        { slug: 'gpt-5-mini', displayName: 'GPT-5 mini' },
      ],
    });
    const record = (await h.valueOf('issued-client-1')) as { tokens: unknown } | undefined;
    expect(record?.tokens).not.toBeNull();
    // The list was fetched with the access token the sign-in issued, and its hidden model is not a row.
    expect(h.modelRequests).toEqual([`Bearer ${await h.storedToken()}`]);
    expect(h.chatgptRows().map((row) => [row.model, row.availability])).toEqual([
      ['gpt-5', 'available'],
      ['gpt-5-mini', 'available'],
    ]);
    const status = await h.plan.status();
    expect(status).toMatchObject({
      available: true,
      pending: false,
      signedIn: true,
      planUse: 'granted',
      models: [
        { slug: 'gpt-5', displayName: 'GPT-5' },
        { slug: 'gpt-5-mini', displayName: 'GPT-5 mini' },
      ],
    });
    h.expectNoSecrets(status);
  });

  test('sign-in abandoned: pending ends, and the pointer, credential and rows are unchanged', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const pointer = await h.store.read(CHATGPT_ACCOUNT_KEY);
    const credential = await h.store.read('issued-client-1');
    const rows = h.chatgptRows();

    await h.plan.startSignIn();
    expect(await h.pending()).toBe(true);
    h.lifetime.resolve();
    await h.plan.idle();

    expect(await h.pending()).toBe(false);
    expect(await h.store.read(CHATGPT_ACCOUNT_KEY)).toEqual(pointer);
    expect(await h.store.read('issued-client-1')).toEqual(credential);
    expect(h.chatgptRows()).toEqual(rows);
    expect(h.listenerClosures).toEqual(['listener_timeout']);
    h.expectNoSecrets(await h.plan.status());
  });

  test('two windows start a sign-in: the second closes the first listener, and only the second completes', async () => {
    const h = await createHarness();

    const first = await h.plan.startSignIn();
    const second = await h.plan.startSignIn();
    await waitUntil(() => h.listenerClosures.length === 1);

    // The workflow aborts the listener of the attempt it supersedes.
    expect(h.listenerClosures).toEqual(['listener_aborted']);
    // The first window's browser finds nothing listening any more.
    expect(await h.browser(first.authorizationUrl).catch(() => 'refused')).toBe('refused');
    const delivered = await h.browser(second.authorizationUrl);
    expect(delivered.status).toBe(200);
    await h.plan.idle();

    expect(await h.signedIn()).toBe(true);
    // Only the second attempt registered an account.
    expect(h.issuer.requestsTo('/oauth/token')).toHaveLength(1);
    expect(h.chatgptRows()).toHaveLength(2);
    h.expectNoSecrets(await h.plan.status());
  });

  test('host restart with a pending attempt: nothing pending survives, the old state is refused, and a new start works', async () => {
    const h = await createHarness();
    const { authorizationUrl } = await h.plan.startSignIn();
    const oldCallback = h.issuer.authorize(new URL(authorizationUrl));
    await h.plan.close();

    // A new host process over the same home: the store, and the plan over it, start empty.
    const restartedStore = homeCredentialsOver(h.home, h.keys, () => h.clock.time).signInStore;
    const restarted = h.makePlan(restartedStore);
    const refusal = await h.failure(
      createChatgptSignIn({
        store: restartedStore,
        fetch: h.issuer.fetch,
        applicationName: 'Test',
        now: () => h.clock.time,
      }).complete(oldCallback),
    );

    expect(await h.pending(restarted)).toBe(false);
    expect(refusal).toBeInstanceOf(ChatgptSignInError);
    expect((refusal as ChatgptSignInError).code).toBe('state_unknown');
    const started = await restarted.startSignIn();
    expect(new URL(started.authorizationUrl).searchParams.get('state')).not.toBeNull();
    expect(await h.pending(restarted)).toBe(true);
    await restarted.close();
    h.expectNoSecrets(refusal);
  });
});

// The home's lock keeps every other process out, so its store keeps no renewal claim (COR-3553).
describe('a renewal in a locked home', () => {
  test('leaves no claim, and one that was never saved reads as expired after a restart', async () => {
    let failing = 0;
    const h = await createHarness({
      wrapStore: (inner) => ({
        ...inner,
        write: (key, value, expected) => {
          if (key !== CREDENTIAL_KEY || failing === 0) return inner.write(key, value, expected);
          failing -= 1;
          return Promise.reject(new Error('EIO'));
        },
      }),
    });
    await h.signInThroughBrowser();
    h.clock.time += 56 * MINUTE;
    failing = 1;
    await h.plan.accessToken();
    const stored = await homeCredentialsOver(h.home, h.keys, () => h.clock.time).signInStore.read(
      hostRecordKey,
    );
    expect(stored?.value).toHaveProperty('hostId');
    expect(stored?.value).not.toHaveProperty('renewals');

    await h.plan.close();
    h.clock.time += 60 * MINUTE;
    const restarted = h.makePlan();
    await restarted.refresh();
    await h.failure(restarted.accessToken());
    expect(await restarted.status()).toMatchObject({ signedIn: false, expired: true });
    await restarted.close();
  });
});

describe('sign-in and sign-out ordering', () => {
  test('sign-out invalidates a first sign-in whose browser has not returned', async () => {
    const h = await createHarness();
    const { authorizationUrl } = await h.plan.startSignIn();
    expect(await h.plan.signOut()).toEqual({ clearedLocally: true, revocation: 'already_invalid' });
    expect(await h.browser(authorizationUrl).catch(() => 'closed')).toBe('closed');
    expect(await h.pending()).toBe(false);
    expect(await h.signedIn()).toBe(false);
  });

  test('sign-out clears the credential of a callback already exchanging its code', async () => {
    const h = await createHarness();
    const exchanging = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    h.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') === 'authorization_code') {
        exchanging.resolve();
        await reply.promise;
      }
      return undefined;
    };
    const { authorizationUrl } = await h.plan.startSignIn();
    await h.browser(authorizationUrl);
    await exchanging.promise;
    const signOut = h.plan.signOut();
    reply.resolve();
    expect(await signOut).toEqual({ clearedLocally: true, revocation: 'confirmed' });
    expect(await h.signedIn()).toBe(false);
    expect(h.issuer.revokedTokens).toHaveLength(1);
  });

  test('revokes and clears a newly exchanged credential when publishing its pointer fails', async () => {
    const h = await createHarness({
      wrapStore: (store) => ({
        ...store,
        write: (key, value, revision) => {
          if (key === CHATGPT_ACCOUNT_KEY) return Promise.reject(new Error('write refused'));
          return store.write(key, value, revision);
        },
      }),
    });
    await h.signInThroughBrowser();
    expect(await h.valueOf(CHATGPT_ACCOUNT_KEY)).toBeUndefined();
    expect(await h.valueOf('issued-client-1')).toMatchObject({ tokens: null });
    expect(h.issuer.revokedTokens).toHaveLength(1);
    expect(await h.signedIn()).toBe(false);
  });

  test('the model-list deadline also releases a refresh waiting for token renewal', async () => {
    const deadline = new AbortController();
    const h = await createHarness({ modelListSignal: () => deadline.signal });
    await h.signInThroughBrowser();
    const renewing = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    h.clock.time += 56 * MINUTE;
    h.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') === 'refresh_token') {
        renewing.resolve();
        await reply.promise;
      }
      return undefined;
    };
    const refresh = h.plan.refresh();
    await renewing.promise;
    deadline.abort();
    await refresh;
    reply.resolve();
    await h.generate()(context());
    expect(h.modelRequests).toHaveLength(1);
  });
});

describe('overlapping host operations (COR-3248 AC2)', () => {
  const lateModel = { slug: 'late-model', display_name: 'Late', visibility: 'list' };

  test('a sign-out wins over a refresh still waiting for its list: nothing the late answer holds is published or usable', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const before = h.chatgptRows().map((row) => row.model);
    const held = Promise.withResolvers<void>();
    h.listing.gate = held.promise;
    const original = [...h.listed.models];
    h.listed.models = [lateModel];
    const refresh = h.plan.refresh();
    await waitUntil(() => h.modelRequests.length === 2);
    h.listed.models = original;

    await h.plan.signOut();
    held.resolve();
    await refresh;
    await h.plan.idle();

    expect(await h.signedIn()).toBe(false);
    expect(h.chatgptRows().map((row) => row.model)).toEqual(before);
    expect(h.chatgptRows().every((row) => row.availability === 'unavailable')).toBe(true);
    const saved = (await h.valueOf('chatgpt-plan-catalog')) as { models: Array<{ slug: string }> };
    expect(saved.models.map((model) => model.slug)).toEqual(['gpt-5', 'gpt-5-mini']);
    // The revoked connection cannot be used: no call reaches the plan, none reaches a key.
    const refusal = await h.failure(h.generate()(context()));
    expect(h.client.calls).toHaveLength(0);
    expect(h.apiKeyRequests).toEqual([]);
    expect(h.issuer.revokedTokens).toHaveLength(1);
    h.expectNoSecrets(refusal);
  });

  test('a list that began under an earlier grant is dropped after a sign-out and a new sign-in, and the current grant’s list stands', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const held = Promise.withResolvers<void>();
    h.listing.gate = held.promise;
    const original = [...h.listed.models];
    h.listed.models = [lateModel];
    const refresh = h.plan.refresh();
    await waitUntil(() => h.modelRequests.length === 2);
    h.listed.models = original;

    await h.plan.signOut();
    await h.signInThroughBrowser();
    held.resolve();
    await refresh;
    await h.plan.idle();

    expect(await h.signedIn()).toBe(true);
    expect(h.chatgptRows().map((row) => row.model)).toEqual(['gpt-5', 'gpt-5-mini']);
    expect(h.chatgptRows().every((row) => row.availability === 'available')).toBe(true);
    const saved = (await h.valueOf('chatgpt-plan-catalog')) as { models: Array<{ slug: string }> };
    expect(saved.models.map((model) => model.slug)).toEqual(['gpt-5', 'gpt-5-mini']);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('a list and a call that both need a renewal share one renewal and converge on the current grant', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const staleToken = await h.storedToken();
    h.clock.time += 56 * MINUTE;
    const renewals: string[] = [];
    const reply = Promise.withResolvers<void>();
    h.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      renewals.push(form.get('refresh_token') ?? '');
      await reply.promise;
      return undefined;
    };

    const refresh = h.plan.refresh();
    const call = h.generate()(context());
    await waitUntil(() => renewals.length > 0);
    reply.resolve();
    await Promise.all([refresh, call]);

    expect(renewals).toHaveLength(1);
    const current = await h.storedToken();
    expect(current).not.toBe(staleToken);
    expect(h.modelRequests.at(-1)).toBe(`Bearer ${current}`);
    expect(h.client.calls.at(-1)?.authorization).toBe(`Bearer ${current}`);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('a renewal answered after a sign-out saves nothing and sends nothing', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    h.clock.time += 56 * MINUTE;
    const listsBefore = h.modelRequests.length;
    let renewals = 0;
    const reply = Promise.withResolvers<void>();
    h.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      renewals += 1;
      await reply.promise;
      return undefined;
    };

    const call = h.failure(h.generate()(context()));
    await waitUntil(() => renewals === 1);
    const signedOut = h.plan.signOut();
    await waitUntil(
      async () =>
        ((await h.valueOf(CHATGPT_ACCOUNT_KEY)) as { signedOut?: true }).signedOut === true,
    );
    reply.resolve();
    await signedOut;
    await call;
    await h.plan.idle();

    expect(await h.signedIn()).toBe(false);
    const { clientId } = (await h.valueOf(CHATGPT_ACCOUNT_KEY)) as { clientId: string };
    expect((await h.valueOf(clientId)) as { tokens: unknown }).toMatchObject({ tokens: null });
    expect(h.client.calls).toHaveLength(0);
    expect(h.modelRequests).toHaveLength(listsBefore);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('a sign-out beats a renewal answered after it: the runtime that asked gets no token', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    h.clock.time += 56 * MINUTE;
    let renewals = 0;
    const reply = Promise.withResolvers<void>();
    h.issuer.state.onToken = async (form) => {
      if (form.get('grant_type') !== 'refresh_token') return undefined;
      renewals += 1;
      await reply.promise;
      return undefined;
    };

    const asked = h.failure(h.plan.accessToken());
    await waitUntil(() => renewals === 1);
    const signedOut = h.plan.signOut();
    await waitUntil(
      async () =>
        ((await h.valueOf(CHATGPT_ACCOUNT_KEY)) as { signedOut?: true }).signedOut === true,
    );
    reply.resolve();

    // `failure` throws when the call answers: a token handed out would fail the test here.
    await asked;
    await signedOut;
  });

  test('a list still in flight from before a sign-out never replaces the one read after it', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const release = Promise.withResolvers<void>();
    const lists = h.modelRequests.length;
    h.listing.gate = release.promise;
    const before = h.plan.refresh();
    await waitUntil(() => h.modelRequests.length === lists + 1);
    await h.plan.signOut();
    h.listed.models = [{ slug: 'gpt-6', display_name: 'GPT-6', visibility: 'list' }];
    const { authorizationUrl } = await h.plan.startSignIn();
    await h.browser(authorizationUrl);
    const slugs = async () => {
      const status = await h.plan.status();
      return status.models.map((model) => model.slug);
    };
    // The new sign-in's own list is published while the older one is still unanswered.
    await waitUntil(async () => {
      const published = await slugs();
      return published.includes('gpt-6');
    });

    release.resolve();
    await before;
    await h.plan.idle();

    expect(await slugs()).toEqual(['gpt-6']);
  });

  test('a status read from before a sign-in, finishing while it records the selection, leaves its list requested once and published (COR-3428 AC1)', async () => {
    const reads = readBarriers();
    let selecting: (() => Promise<void>) | undefined;
    const h = await createHarness({
      policy: {},
      wrapStore: (inner) => {
        const held = reads.wrapStore(inner);
        return {
          ...held,
          write: async (key, value, expected) => {
            const interleave = key === ELIGIBILITY_KEY ? selecting : undefined;
            if (interleave !== undefined) {
              selecting = undefined;
              await interleave();
            }
            return held.write(key, value, expected);
          },
        };
      },
    });
    await h.signInThroughBrowser();
    await h.plan.signOut();
    const lists = h.modelRequests.length;
    h.listed.models = [newModel];
    const { authorizationUrl } = await h.plan.startSignIn();
    const session = reads.hold(CHATGPT_ACCOUNT_KEY);
    const stale = h.plan.status();
    await session.reached;
    const decision = Promise.withResolvers<() => void>();
    selecting = async () => {
      const asked = reads.hold(ELIGIBILITY_KEY);
      session.release();
      // The stale read has done what it will to the shared session, and is asking the policy.
      await asked.reached;
      decision.resolve(asked.release);
    };

    await h.browser(authorizationUrl);
    await h.plan.idle();
    const release = await decision.promise;
    release();
    await stale;

    expect(h.modelRequests.length - lists).toBe(1);
    expect(h.chatgptRows().map((row) => row.model)).toEqual(['gpt-6']);
  });

  test('a status read from before a sign-out, finishing during it, does not make the plan look signed in, available or eligible (COR-3428 AC2)', async () => {
    const reads = readBarriers();
    const removal = heldRemoval();
    const h = await createHarness({
      policy: {},
      wrapStore: reads.wrapStore,
      removeSupersededRecords: removal.remove,
    });
    await h.signInThroughBrowser();
    const session = reads.hold(CREDENTIAL_KEY);
    const stale = h.plan.status();
    await session.reached;
    const removing = removal.hold();
    const signedOut = h.plan.signOut();
    await removing.reached;

    session.release();
    const answer = await stale;

    expect(answer.signedIn).toBe(false);
    expect(answer.planUse).toBeUndefined();
    expect(h.plan.hostProviders()[0]?.signedIn).toBe(false);
    removing.release();
    await signedOut;
  });

  test('a status read from before a sign-out, finishing after it, does not make the plan look signed in, available or eligible (COR-3428 AC2)', async () => {
    const reads = readBarriers();
    const h = await createHarness({ policy: {}, wrapStore: reads.wrapStore });
    await h.signInThroughBrowser();
    const session = reads.hold(CREDENTIAL_KEY);
    const stale = h.plan.status();
    await session.reached;
    await h.plan.signOut();
    // The overtaken read reads the account again: by then it has published what it will.
    const published = sampleAtNextRead(
      reads,
      CHATGPT_ACCOUNT_KEY,
      () => h.plan.hostProviders()[0]?.signedIn,
    );

    session.release();
    const answer = await stale;

    expect(answer.signedIn).toBe(false);
    expect(answer.planUse).toBeUndefined();
    expect(h.plan.hostProviders()[0]?.signedIn).toBe(false);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);
    expect(published).toEqual([false]);
  });

  test('a status read straddling two credential changes reads once more and no further, and claims no session it cannot vouch for (COR-3428 AC2, AC4)', async () => {
    const reads = readBarriers();
    const removal = heldRemoval();
    const h = await createHarness({
      wrapStore: reads.wrapStore,
      removeSupersededRecords: removal.remove,
    });
    const { answer, readsAfter, signedOut, finish } = await overtakenTwice(h, reads, removal, () =>
      h.plan.status(),
    );

    // No third read of the account, though the credential changed under the second too.
    expect(readsAfter).toBe(0);
    expect(answer).toMatchObject({ signedIn: false, accountUnknown: true });
    expect(answer.planUse).toBeUndefined();
    finish();
    await signedOut;
  });

  test('a Codex call that asks while two credential changes overtake it starts no API-key client (COR-3428)', async () => {
    const reads = readBarriers();
    const removal = heldRemoval();
    const h = await createHarness({
      wrapStore: reads.wrapStore,
      removeSupersededRecords: removal.remove,
    });
    const { codex, started } = codexOver(h.plan);

    const { signedOut, finish } = await overtakenTwice(h, reads, removal, () =>
      codex.modelChoices().catch((error: unknown) => error),
    );

    expect(started).toEqual([]);
    finish();
    await signedOut;
  });

  test.each([
    ['the account pointer', CHATGPT_ACCOUNT_KEY],
    ['the credential record', CREDENTIAL_KEY],
  ])(
    'an account whose %s cannot be read is unknown, and Codex starts no API-key client (COR-3428)',
    async (_record, key) => {
      const reads = readBarriers();
      const h = await createHarness({ wrapStore: reads.wrapStore });
      await h.signInThroughBrowser();
      const { codex, started } = codexOver(h.plan);
      reads.breakReads(key);

      await codex.modelChoices().catch((error: unknown) => error);

      expect(started).toEqual([]);
      expect(await codex.ready()).toBe(false);
      expect(await codex.status()).toMatchObject({
        billing: undefined,
        planNeedsAttention: true,
      });
      const status = await h.plan.status();
      expect(status).toMatchObject({ signedIn: false, accountUnknown: true });
      expect(status.expired).toBeUndefined();
      expect(status.models.map((model) => model.slug)).toEqual(['gpt-5', 'gpt-5-mini']);
      expect(h.plan.hostProviders()[0]?.signedIn).toBe(false);
    },
  );

  test('the label Codex keys the plan by changes on sign-in and sign-out, and survives a restart (COR-3257)', async () => {
    const h = await createHarness();
    expect(await h.plan.lentIdentity()).toBeUndefined();
    await h.signInThroughBrowser();
    const first = await h.plan.lentIdentity();
    const revision = h.plan.revision();
    expect(first?.label).toBeDefined();
    expect(await h.plan.lentIdentity()).toEqual(first);
    const restarted = await h.makePlan().lentIdentity();
    expect(restarted?.label).toBe(first?.label);

    await h.plan.signOut();
    expect(h.plan.revision()).toBeGreaterThan(revision);
    await h.signInThroughBrowser();
    const again = await h.plan.lentIdentity();
    expect(again?.label).not.toBe(first?.label);
  });

  test('Codex is admitted on the selection the plan’s own sign-in recorded, also after a restart (COR-3257)', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    await h.plan.idle();
    for (const plan of [h.plan, h.makePlan()]) {
      const started: string[] = [];
      const spies = [
        spyOn(codexProcess, 'executableVersion').mockResolvedValue(PINNED_CODEX_VERSION),
        spyOn(codexProcess, 'startCodexClient').mockImplementation(async (configuration) => {
          started.push(configuration.credential?.kind ?? 'none');
          if (configuration.codexHome !== undefined) throw new Error('no reply runs in this test');
          return {
            listModels: async () => ({
              data: [{ model: 'gpt-5', displayName: 'GPT-5', hidden: false }],
              nextCursor: null,
            }),
            close: async () => undefined,
            closed: Promise.resolve(),
          } as unknown as Awaited<ReturnType<typeof codexProcess.startCodexClient>>;
        }),
      ];
      codexSpies.push(...spies);
      const directory = mkdtempSync(join(tmpdir(), 'interborough-codex-plan-'));
      codexHomes.push(directory);
      const installed = join(directory, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin');
      mkdirSync(installed, { recursive: true });
      writeFileSync(join(installed, 'codex'), '', { mode: 0o755 });
      const codex = createCodexHost({
        home: directory,
        enabled: () => true,
        plan,
        readOpenAIKey: async () => undefined,
        connections: {
          planId: CHATGPT_CONNECTION_ID,
          keyId: 'connection-key',
          principal: 'host-owner',
          workspace: 'deployment-1',
          environment: 'user-installation',
          localCredentialStorage: true,
          state: createCredentialEligibilityStore(h.store),
        },
        bureau: () => undefined,
      });
      await codex.modelChoices();
      const resolved = codex.resolveFileAgent({
        name: 'Release notes',
        description: null,
        instructions: '',
        model: 'codex/gpt-5',
        codex: { workingDirectory: directory },
        tools: [],
        card: [],
        a2a: false,
      });
      if (resolved === undefined || !('runner' in resolved) || resolved.runner.fork === undefined)
        throw new Error('expected a runner that can reply');
      const refused = await rejectionOf(
        resolved.runner.fork({ threadId: 'thread-1', lastTurnId: 'turn-1' }),
      );
      // Admission passed: only the client this test refuses to start stopped the reply.
      expect(started).toEqual(['plan-token', 'plan-token']);
      expect(refused).toMatchObject({ reason: 'runtime-unavailable' });
      await codex.close();
      for (const spy of spies) spy.mockRestore();
    }
  });

  test('a saved label that does not parse is no label, not a new one (COR-3257)', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    await h.plan.idle();
    const stored = await h.store.read('chatgpt-plan-revision');
    await h.store.write('chatgpt-plan-revision', { version: 2 }, stored?.revision);

    const lent = await h.plan.lentIdentity();
    expect(lent?.label).toBeUndefined();
    const kept = await h.store.read('chatgpt-plan-revision');
    expect(kept?.value).toEqual({ version: 2 });
  });

  test('a saved account record that does not parse is unknown, not an account never connected (COR-3428)', async () => {
    const h = await createHarness();
    await h.store.write(CHATGPT_ACCOUNT_KEY, { version: 2 }, undefined);
    const { codex, started } = codexOver(h.plan);

    await codex.modelChoices().catch((error: unknown) => error);

    expect(started).toEqual([]);
    expect(await h.plan.status()).toMatchObject({ signedIn: false, accountUnknown: true });
  });

  test('a saved account record that parses, with no credential left, is nobody signed in (COR-3428)', async () => {
    const h = await createHarness();
    await h.store.write(CHATGPT_ACCOUNT_KEY, { version: 1, clientId: 'removed' }, undefined);
    const { codex, started } = codexOver(h.plan);

    await codex.modelChoices().catch((error: unknown) => error);

    expect(started).toEqual(['api-key']);
    const status = await h.plan.status();
    expect(status.accountUnknown).toBeUndefined();
  });

  test('an account never connected, or signed out, still bills the saved API key (COR-3428)', async () => {
    const h = await createHarness();
    const never = codexOver(h.plan);
    await never.codex.modelChoices().catch((error: unknown) => error);
    expect(never.started).toEqual(['api-key']);
    const status = await h.plan.status();
    expect(status.accountUnknown).toBeUndefined();

    await h.signInThroughBrowser();
    await h.plan.signOut();
    const out = codexOver(h.plan);
    await out.codex.modelChoices().catch((error: unknown) => error);
    expect(out.started).toEqual(['api-key']);
  });

  test.each([
    ['the account pointer', CHATGPT_ACCOUNT_KEY],
    ['the credential record', CREDENTIAL_KEY],
  ])(
    'a later read failing at %s before the sign-in has loaded does not revoke it (COR-3428)',
    async (_record, key) => {
      const reads = readBarriers();
      const writes = writeHooks();
      const h = await createHarness({
        policy: {},
        wrapStore: (inner) => writes.wrapStore(reads.wrapStore(inner)),
      });
      await h.signInThroughBrowser();
      await h.plan.signOut();
      const lists = h.modelRequests.length;
      h.listed.models = [newModel];
      const { authorizationUrl } = await h.plan.startSignIn();
      const loading = Promise.withResolvers<ReturnType<typeof reads.hold>>();
      writes.after(CHATGPT_ACCOUNT_KEY, () => loading.resolve(reads.hold(CHATGPT_ACCOUNT_KEY)));
      await h.browser(authorizationUrl);
      const load = await loading.promise;
      await load.reached;

      const failing = reads.hold(key);
      const poll = h.plan.status();
      await failing.reached;
      failing.fail();
      await poll;
      load.release();
      await h.plan.idle();

      expect(await h.plan.status()).toMatchObject({
        signedIn: true,
        attempt: { outcome: 'completed' },
      });
      expect(await h.valueOf(CHATGPT_ACCOUNT_KEY)).not.toMatchObject({ signedOut: true });
      expect(h.modelRequests.length - lists).toBe(1);
    },
  );

  test('a read failing after the sign-in has loaded, before the selection, does not revoke it, and the models come back (COR-3428)', async () => {
    const reads = readBarriers();
    const writes = writeHooks();
    const h = await createHarness({
      policy: {},
      wrapStore: (inner) => writes.wrapStore(reads.wrapStore(inner)),
    });
    await h.signInThroughBrowser();
    await h.plan.signOut();
    const { authorizationUrl } = await h.plan.startSignIn();
    const loading = Promise.withResolvers<ReturnType<typeof reads.hold>>();
    // The sign-in's own load has published its account once it asks the policy.
    writes.after(CHATGPT_ACCOUNT_KEY, () => loading.resolve(reads.hold(ELIGIBILITY_KEY)));
    await h.browser(authorizationUrl);
    const load = await loading.promise;
    await load.reached;

    const failing = reads.hold(CHATGPT_ACCOUNT_KEY);
    const poll = h.plan.status();
    await failing.reached;
    failing.fail();
    await poll;
    load.release();
    await h.plan.idle();

    expect(await h.valueOf(CHATGPT_ACCOUNT_KEY)).not.toMatchObject({ signedOut: true });
    expect(await h.plan.status()).toMatchObject({
      signedIn: true,
      attempt: { outcome: 'completed' },
    });
    await h.plan.idle();
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['available', 'available']);
  });

  test('an expiry a status poll notices first takes the models away, once (COR-3428)', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    h.clock.time += 56 * MINUTE;
    h.issuer.state.onToken = (form) =>
      form.get('grant_type') === 'refresh_token'
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : undefined;
    // The list's renewal finds the expiry and tells nobody.
    await h.plan.refresh();
    await h.plan.idle();
    // A reload that has not taken the rows yet when later polls ask.
    let reloads = 0;
    const taking = Promise.withResolvers<void>();
    h.plan.attach(async () => {
      reloads += 1;
      await taking.promise;
      await h.manager.reload();
    });

    await Promise.all([h.plan.status(), h.plan.status()]);
    await h.plan.status();
    const whileTaking = reloads;
    // Released before the assertion, so a failure never leaves the teardown waiting on it.
    taking.resolve();
    expect(whileTaking).toBe(1);
    await h.plan.idle();
    await h.plan.status();
    await h.plan.idle();

    expect(reloads).toBe(1);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);
  });

  test('an eligibility decision begun while signed out does not replace the one from the sign-in after it (COR-3428 AC3)', async () => {
    const reads = readBarriers();
    const h = await createHarness({ policy: {}, wrapStore: reads.wrapStore });
    await h.signInThroughBrowser();
    await h.plan.signOut();
    const { authorizationUrl } = await h.plan.startSignIn();
    // A denying decision reads the record to build its request, then once to judge it.
    const decision = reads.hold(ELIGIBILITY_KEY, 1);
    const stale = h.plan.status();
    await decision.reached;
    await h.browser(authorizationUrl);
    await h.plan.idle();
    // The overtaken read reads the account again: by then its decision has published or not.
    const published = sampleAtNextRead(
      reads,
      CHATGPT_ACCOUNT_KEY,
      () => h.plan.hostProviders()[0]?.signedIn,
    );

    decision.release();

    expect(await stale).toMatchObject({ signedIn: true, planUse: 'granted' });
    expect(h.plan.hostProviders()[0]?.signedIn).toBe(true);
    expect(published).toEqual([true]);
  });

  test('an eligibility decision answered late does not replace a later one under the same credential (COR-3428 AC3)', async () => {
    const reads = readBarriers();
    const h = await createHarness({ policy: {}, wrapStore: reads.wrapStore });
    await h.signInThroughBrowser();
    // An admitting decision reads the record four times: hold its last judgement.
    const decision = reads.hold(ELIGIBILITY_KEY, 3);
    const older = h.plan.status();
    await decision.reached;
    await spendElsewhere(h);
    expect(await h.plan.status()).toMatchObject({ signedIn: false, denied: 'selection' });

    decision.release();

    expect(await older).toMatchObject({ signedIn: false, denied: 'selection' });
    expect(h.plan.hostProviders()[0]?.signedIn).toBe(false);
  });

  test('of two overlapping status reads with no credential change, the later-begun one stands and both answer (COR-3428 AC4)', async () => {
    const reads = readBarriers();
    const h = await createHarness({ wrapStore: reads.wrapStore });
    await h.signInThroughBrowser();
    const session = reads.hold(CHATGPT_ACCOUNT_KEY);
    const older = h.plan.status();
    await session.reached;
    // Another process over the same store marks the account signed out: no transition is told.
    const pointer = await h.store.read(CHATGPT_ACCOUNT_KEY);
    await h.store.write(
      CHATGPT_ACCOUNT_KEY,
      { version: 1, clientId: 'issued-client-1', signedOut: true },
      pointer?.revision,
    );

    expect(await h.signedIn()).toBe(false);
    session.release();

    expect(await older).toMatchObject({ signedIn: false });
    expect(h.plan.hostProviders()[0]?.signedIn).toBe(false);
  });

  test('a read that fails late does not clear the session a later read found, and one that fails alone is no session (COR-3428 AC4)', async () => {
    const reads = readBarriers();
    const h = await createHarness({ wrapStore: reads.wrapStore });
    await h.signInThroughBrowser();
    const late = reads.hold(CHATGPT_ACCOUNT_KEY);
    const older = h.plan.status();
    await late.reached;
    expect(await h.signedIn()).toBe(true);

    late.fail();

    expect(await older).toMatchObject({ signedIn: true, planUse: 'granted' });
    const alone = reads.hold(CHATGPT_ACCOUNT_KEY);
    const unread = h.plan.status();
    await alone.reached;
    alone.fail();
    expect(await unread).toMatchObject({ signedIn: false });
  });

  test('a saved list read late does not replace the list fetched meanwhile (COR-3428)', async () => {
    const reads = readBarriers();
    const h = await createHarness({ wrapStore: reads.wrapStore });
    await h.signInThroughBrowser();
    const restarted = h.makePlan();
    const saved = reads.hold('chatgpt-plan-catalog');
    const first = restarted.status();
    await saved.reached;
    h.listed.models = [newModel];
    await restarted.refresh();

    saved.release();
    const answer = await first;

    expect(answer.models.map((model) => model.slug)).toEqual(['gpt-6']);
    await restarted.close();
  });

  test('a sign-out that cannot remove an older record fails, and signing out again tries it again', async () => {
    let removals = 0;
    const h = await createHarness({
      removeSupersededRecords: async () => {
        removals += 1;
        if (removals === 1) throw new Error('the older record is still readable');
      },
    });
    await h.signInThroughBrowser();

    expect(await rejectionOf(h.plan.signOut())).toBeInstanceOf(ChatgptOlderRecordError);

    // The account is signed out all the same: the failure is that an older build could read it.
    expect(await h.signedIn()).toBe(false);
    await h.plan.signOut();
    expect(removals).toBe(2);
  });

  test('a cancelled sign-in closes its listener, so its callback is refused', async () => {
    const h = await createHarness();
    const { authorizationUrl, attemptId } = await h.plan.startSignIn();

    await h.plan.cancelSignIn(attemptId);

    await rejectionOf(h.browser(authorizationUrl));
    expect(await h.signedIn()).toBe(false);
  });

  test('a saved list that does not parse, or belongs to another account, restores no rows', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const saved = (await h.valueOf('chatgpt-plan-catalog')) as Record<string, unknown>;
    const unusable: unknown[] = [
      { ...saved, version: 2 },
      { ...saved, subject: 'another-subject' },
      { ...saved, freshness: 7 },
      { ...saved, models: 'gpt-5' },
      { ...saved, models: [{ slug: 'gpt-5' }] },
      { ...saved, models: [{ displayName: 'GPT-5' }] },
      { ...saved, models: [null] },
      { ...saved, more: true },
      { ...saved, models: [{ slug: 'gpt-5', displayName: 'GPT-5', more: true }] },
      JSON.stringify(saved).slice(0, 20),
      Object.create(saved),
    ];
    for (const value of unusable) {
      const current = await h.store.read('chatgpt-plan-catalog');
      await h.store.write('chatgpt-plan-catalog', value, current?.revision);
      const status = await h.makePlan().status();
      expect(status.models).toEqual([]);
    }
    // The control: the record as written restores them.
    const current = await h.store.read('chatgpt-plan-catalog');
    await h.store.write('chatgpt-plan-catalog', saved, current?.revision);
    const status = await h.makePlan().status();
    expect(status.models.map((model) => model.slug)).toEqual(['gpt-5', 'gpt-5-mini']);
  });

  test('saves the list as this record and no other: the persisted format, version 1', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();

    expect(JSON.stringify(await h.valueOf('chatgpt-plan-catalog'))).toBe(
      '{"version":1,"subject":"subject-issued-client-1","freshness":"2026-12-12T12:00:00.000Z",' +
        '"models":[{"slug":"gpt-5","displayName":"GPT-5"},{"slug":"gpt-5-mini","displayName":"GPT-5 mini"}]}',
    );
  });

  test('never replaces a list a newer version saved', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const newer = { version: 2, subject: 'subject-issued-client-1', added: 'by a newer host' };
    const current = await h.store.read('chatgpt-plan-catalog');
    await h.store.write('chatgpt-plan-catalog', newer, current?.revision);
    const stored = await h.store.read('chatgpt-plan-catalog');

    await h.makePlan().refresh();

    expect(await h.store.read('chatgpt-plan-catalog')).toEqual(stored);
  });

  test('a list saved by an older host in its account pointer comes back until this host saves its own', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const { clientId } = (await h.valueOf(CHATGPT_ACCOUNT_KEY)) as { clientId: string };
    const { version: _version, ...catalog } = (await h.valueOf('chatgpt-plan-catalog')) as Record<
      string,
      unknown
    >;
    const pointer = await h.store.read(CHATGPT_ACCOUNT_KEY);
    await h.store.write(CHATGPT_ACCOUNT_KEY, { version: 1, clientId, catalog }, pointer?.revision);
    // An older home has no record of this host's.
    h.home.state.secrets.delete(
      credentialSecretName(
        signInBindingOf(TEST_OWNER, h.home.bungalow.workspaceId, 'chatgpt-plan-catalog'),
      ),
    );
    expect(await h.store.read('chatgpt-plan-catalog')).toBeUndefined();

    const status = await h.makePlan().status();

    expect(status.models.map((model) => model.slug)).toEqual(['gpt-5', 'gpt-5-mini']);
  });

  test('a save delayed past a sign-out and a new sign-in does not replace the newer list', async () => {
    let hold: Promise<void> | undefined;
    let held = 0;
    const h = await createHarness({
      wrapStore: (inner) => ({
        ...inner,
        read: async (key) => {
          if (key === 'chatgpt-plan-catalog' && hold !== undefined && held === 0) {
            held += 1;
            await hold;
          }
          return inner.read(key);
        },
      }),
    });
    await h.signInThroughBrowser();
    const release = Promise.withResolvers<void>();
    hold = release.promise;
    h.listed.models = [{ slug: 'older-model', display_name: 'Older', visibility: 'list' }];
    const refresh = h.plan.refresh();
    await waitUntil(() => held === 1);
    h.listed.models = [{ slug: 'newer-model', display_name: 'Newer', visibility: 'list' }];

    await h.plan.signOut();
    await h.signInThroughBrowser();
    release.resolve();
    await refresh;
    await h.plan.idle();

    const saved = (await h.valueOf('chatgpt-plan-catalog')) as { models: Array<{ slug: string }> };
    expect(saved.models.map((model) => model.slug)).toEqual(['newer-model']);
  });

  test('no token, list or account detail reaches what a plugin or a browser is given', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const [contributed] = h.plan.hostProviders();
    const routes = chatgptRoutes(h.plan, () => undefined) as unknown as Record<
      string,
      Record<string, (request: Request) => Promise<Response>>
    >;
    const answer = await routes['/host/chatgpt']!['GET']!(new Request('http://host/host/chatgpt'));
    const body = await answer.text();

    // The provider the plan contributes carries no key and no configuration a plugin could read.
    expect(contributed?.secretKey).toBeUndefined();
    expect(contributed?.configuration).toBeUndefined();
    const projected = { ...contributed, definition: undefined };
    h.expectNoSecrets(projected, body, await h.plan.status());
    for (const token of h.issuer.issuedTokens) expect(body).not.toContain(token);
  });
});

describe('a signed-in call (AC4)', () => {
  test('sends the current access token, and renews first once the token is in the renewal window', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const generate = h.generate();

    await generate(context());
    const first = await h.storedToken();
    h.clock.time += 56 * MINUTE;
    await generate(context());
    const second = await h.storedToken();

    expect(second).not.toBe(first);
    expect(h.client.calls.map((call) => call.authorization)).toEqual([
      `Bearer ${first}`,
      `Bearer ${second}`,
    ]);
    expect(
      h.issuer
        .requestsTo('/oauth/token')
        .filter((request) => request.form.get('grant_type') === 'refresh_token'),
    ).toHaveLength(1);
    h.expectNoSecrets();
  });

  test('two calls that need renewal at once make one token request and both send the renewed token', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const generate = h.generate();
    const before = await h.storedToken();
    h.clock.time += 56 * MINUTE;

    await Promise.all([generate(context()), generate(context())]);
    const renewed = await h.storedToken();

    expect(renewed).not.toBe(before);
    expect(
      h.issuer
        .requestsTo('/oauth/token')
        .filter((request) => request.form.get('grant_type') === 'refresh_token'),
    ).toHaveLength(1);
    expect(h.client.calls.map((call) => call.authorization)).toEqual([
      `Bearer ${renewed}`,
      `Bearer ${renewed}`,
    ]);
    h.expectNoSecrets();
  });
});

describe('a credential that stops working (AC3)', () => {
  test('renewal fails terminally mid-run: token-unavailable with sign_in_again, not retried, no API-key request, rows unavailable', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const generate = h.generate();
    await generate(context());
    h.clock.time += 56 * MINUTE;
    h.issuer.state.onToken = (form) =>
      form.get('grant_type') === 'refresh_token'
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : undefined;

    const error = await h.failure(generate(context()));
    await h.plan.idle();
    const replacedOnce = h.replaced.length;
    const next = await h.failure(h.generate()(context()));
    await h.plan.idle();

    // A call refused while the plan is already unusable does not touch the catalog again.
    expect(h.replaced.length).toBe(replacedOnce);
    for (const failed of [error, next]) {
      expect(isOpenAIPlanError(failed)).toBe(true);
      expect(failed).toMatchObject({ kind: 'token-unavailable', retryable: false });
      expect(((failed as Error).cause as ChatgptSignInError).code).toBe('sign_in_again');
    }
    // One request was ever made to the plan, and the key's endpoint saw none.
    expect(h.client.calls).toHaveLength(1);
    expect(h.apiKeyRequests).toEqual([]);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);
    expect(await h.signedIn()).toBe(false);
    h.expectNoSecrets(error, next);
  });

  test('sign-out during a run: the call already sent finishes, the next fails token-unavailable, rows unavailable', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const sent = Promise.withResolvers<void>();
    h.client.gate = sent.promise;
    const generate = h.generate();

    const inFlight = generate(context());
    await waitUntil(() => h.client.calls.length === 1);
    const result = await h.plan.signOut();
    sent.resolve();
    const finished = await inFlight;

    expect(result).toEqual({ revocation: 'confirmed', clearedLocally: true });
    expect(JSON.stringify(finished)).toContain('Hello');
    const error = await h.failure(generate(context()));
    expect(isOpenAIPlanError(error)).toBe(true);
    expect(error).toMatchObject({ kind: 'token-unavailable' });
    expect(((error as Error).cause as ChatgptSignInError).code).toBe('sign_in_again');
    expect(h.client.calls).toHaveLength(1);
    expect(h.apiKeyRequests).toEqual([]);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);
    h.expectNoSecrets(error, result);
  });

  test('sign-out that cannot clear the record locally: the result says so, still signed in, rows stay available', async () => {
    let blocked = false;
    const h = await createHarness({
      wrapStore: (inner) => ({
        ...inner,
        write: (key, value, expected) =>
          blocked && key === 'issued-client-1'
            ? Promise.resolve({ ok: false as const, reason: 'conflict' as const })
            : inner.write(key, value, expected),
      }),
    });
    await h.signInThroughBrowser();
    blocked = true;

    const result = await h.plan.signOut();

    expect(result).toEqual({ revocation: 'not_confirmed', clearedLocally: false });
    expect(await h.signedIn()).toBe(true);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['available', 'available']);
    h.expectNoSecrets(result);
  });

  test('restart after terminal renewal failure restores the same account’s unavailable models', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    h.clock.time += 56 * MINUTE;
    h.issuer.state.onToken = (form) =>
      form.get('grant_type') === 'refresh_token'
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : undefined;

    await h.failure(h.generate()(context()));
    await h.plan.close();
    const restarted = h.makePlan();
    try {
      await restarted.refresh();
      expect(await restarted.status()).toMatchObject({ signedIn: false, expired: true });
      expect(restarted.hostProviders()[0]?.showModelsWhenUnavailable).toBe(true);
      expect(
        restarted
          .hostProviders()[0]
          ?.rows.map(({ model, availability }) => ({ model, availability })),
      ).toEqual([
        { model: 'gpt-5', availability: 'unavailable' },
        { model: 'gpt-5-mini', availability: 'unavailable' },
      ]);
    } finally {
      await restarted.close();
    }
  });
});

describe('a plan failure never reaches for an API key (AC5)', () => {
  test('after a usage limit with openai-api-key set, the run fails with that error and the key endpoint saw nothing', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    expect(h.manager.current().apiKeys.get('openai')).toBe('sk-fixture-api-key-not-for-the-plan');
    h.client.failure = Object.assign(new Error('rate limited'), {
      status: 429,
      code: 'subscription_sharing_usage_limit_exceeded',
    });

    const error = await h.failure(h.generate()(context()));

    expect(isOpenAIPlanError(error)).toBe(true);
    expect(error).toMatchObject({ kind: 'usage-limit', retryable: false });
    // Sent once, never resent, and the plan's token went with it, not the key.
    expect(h.client.calls).toHaveLength(1);
    expect(h.client.calls[0]?.authorization).toBe(`Bearer ${await h.storedToken()}`);
    expect(h.apiKeyRequests).toEqual([]);
    h.expectNoSecrets(error);
  });
});

describe('the rows of the plan (AC6)', () => {
  test('one row per listed slug, on the gpt-4o row, text only, unpriced, without the fields the plan refuses', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    const limits = openAIResponsesRows().find((row) => row.model === 'gpt-4o');
    if (limits === undefined) throw new Error('no gpt-4o row');

    const rows = h.chatgptRows();

    expect(rows.map((row) => row.model)).toEqual(['gpt-5', 'gpt-5-mini']);
    for (const [index, row] of rows.entries()) {
      expect(row).toMatchObject({
        provider: 'chatgpt',
        endpoint: 'responses',
        aliases: [],
        modelClass: index === 0 ? 'GPT-5' : 'GPT-5 mini',
        contextWindowTokens: 128_000,
        maxOutputTokens: 16_384,
        tools: true,
        streaming: true,
        structuredOutput: true,
        endpointAmbiguous: false,
        availability: 'available',
      });
      expect(row.contextWindowTokens).toBe(limits.contextWindowTokens);
      expect(Object.hasOwn(row, 'pricing')).toBe(false);
      for (const [modality, support] of Object.entries(row.modalities)) {
        expect(support.input || support.output).toBe(modality === 'text');
      }
      for (const field of [
        'maximumTokens',
        'temperature',
        'topP',
        'stopSequences',
        'requestMetadata',
      ]) {
        expect(row.parameterCompatibility).not.toContain(field as never);
      }
      expect(row.effort.nativeMapping).toBe('unsupported');
      expect(row.effort.portable).toEqual([]);
    }
  });

  test('effort high sends no reasoning to gpt-5', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();

    await h.generate('gpt-5')(
      context({ steering: { effort: 'high', paused: false, configVersion: 1 } }),
    );

    expect(h.client.calls).toHaveLength(1);
    expect(h.client.calls[0]?.params).not.toHaveProperty('reasoning');
    expect(h.client.calls[0]?.params['model']).toBe('gpt-5');
  });

  test('a failed fetch keeps the previous list, and no list means no rows', async () => {
    const h = await createHarness();
    expect(h.chatgptRows()).toHaveLength(0);
    expect(h.plan.hostProviders()).toEqual([]);
    await h.signInThroughBrowser();
    expect(h.chatgptRows()).toHaveLength(2);
    const rows = h.chatgptRows();
    h.issuer.state.onToken = () => Response.json({ error: 'server_error' }, { status: 503 });
    h.clock.time += 56 * MINUTE;

    await h.plan.refresh();

    expect(h.plan.hostProviders()[0]?.rows).toHaveLength(2);
    expect(h.chatgptRows().map((row) => row.model)).toEqual(rows.map((row) => row.model));
  });

  test('a reasoning model of the list maps its effort natively, and sends it', async () => {
    const h = await createHarness({
      models: [{ slug: 'o3', display_name: 'o3', visibility: 'list' }],
    });
    await h.signInThroughBrowser();

    await h.generate('o3')(
      context({ steering: { effort: 'high', paused: false, configVersion: 1 } }),
    );

    expect(h.chatgptRows().map((row) => row.effort.nativeMapping)).toEqual(['native']);
    expect(h.client.calls[0]?.params['reasoning']).toEqual({ effort: 'high' });
  });
});

describe('a sign-in again (decision: one account per home)', () => {
  test('signing in as another account is refused, and no list of its models is published', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    await h.plan.signOut();
    h.listed.models = [{ slug: 'gpt-6', display_name: 'GPT-6', visibility: 'list' }];

    const { authorizationUrl } = await h.plan.startSignIn();
    await h.browser(authorizationUrl, 'another-subject');
    await h.plan.idle();

    expect(await h.signedIn()).toBe(false);
    const status = await h.plan.status();
    expect(status.models.map((model) => model.slug)).not.toContain('gpt-6');
  });

  test('after a sign-out, signing in reuses the saved account and brings the rows back', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    await h.plan.signOut();
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);

    const { authorizationUrl } = await h.plan.startSignIn();
    const url = new URL(authorizationUrl);
    const delivered = await h.browser(authorizationUrl);
    await h.plan.idle();

    // The pointer names the account the sign-out left, and the issuer is asked about that one.
    expect(url.searchParams.get('client_id')).toBe('issued-client-1');
    expect(delivered.status).toBe(200);
    expect(await h.valueOf(CHATGPT_ACCOUNT_KEY)).toEqual({
      version: 1,
      clientId: 'issued-client-1',
    });
    // The list is the host's own record beside the account's, never part of the pointer.
    expect(await h.valueOf('chatgpt-plan-catalog')).toEqual({
      version: 1,
      subject: 'subject-issued-client-1',
      freshness: new Date(h.clock.time).toISOString(),
      models: [
        { slug: 'gpt-5', displayName: 'GPT-5' },
        { slug: 'gpt-5-mini', displayName: 'GPT-5 mini' },
      ],
    });
    expect(await h.signedIn()).toBe(true);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['available', 'available']);
    // The URL carries `id_token_hint`, the one issued value a start answer holds: never an access
    // or a refresh token.
    const hint = url.searchParams.get('id_token_hint');
    expect(hint).not.toBeNull();
    for (const token of h.issuer.issuedTokens) {
      if (token !== hint) expect(authorizationUrl).not.toContain(token);
    }
    h.expectNoSecrets(await h.plan.status());
  });
});

describe('a catalog edit for a model the list no longer holds', () => {
  test('costs the plan its rows, not the other providers theirs, and the edit overrides the limits once the model returns', async () => {
    const h = await createHarness();
    h.home.state.configuration = JSON.stringify({
      catalog: [{ provider: 'chatgpt', model: 'gpt-5', contextWindowTokens: 64_000 }],
    });
    await h.signInThroughBrowser();
    expect(h.chatgptRows().map((row) => [row.model, row.contextWindowTokens])).toEqual([
      ['gpt-5', 64_000],
      ['gpt-5-mini', 128_000],
    ]);

    // The vendor drops gpt-5 from its list: the edit now names nothing.
    h.listed.models = h.listed.models.filter((model) => model.slug !== 'gpt-5');
    await h.plan.refresh();
    await h.manager.reload();

    expect(h.chatgptRows()).toEqual([]);
    expect(h.manager.current().rows.some((row) => row.provider === 'openai')).toBe(true);
    expect(() => h.manager.generateFor({ provider: 'openai', model: 'gpt-4.1' })).not.toThrow();
    expect(
      h.warnings.filter((warning) => warning.includes('chatgpt models are not offered')),
    ).toHaveLength(1);
    // Calls and reloads go on without repeating the warning.
    await h.manager.reload();
    expect(
      h.warnings.filter((warning) => warning.includes('chatgpt models are not offered')),
    ).toHaveLength(1);

    h.listed.models = [...PLAN_MODELS];
    await h.plan.refresh();
    await h.manager.reload();

    expect(h.chatgptRows().map((row) => [row.model, row.contextWindowTokens])).toEqual([
      ['gpt-5', 64_000],
      ['gpt-5-mini', 128_000],
    ]);
  });
});

/** Another host process over the same store records a failure: the entitlement is gone. */
async function spendElsewhere(
  h: Awaited<ReturnType<typeof createHarness>>,
  code?: 'reauthorize',
): Promise<void> {
  const state = (await h.valueOf('eligibility-state')) as {
    selections: Record<string, { accountId: string }>;
  };
  const accountId = state.selections[CHATGPT_CONNECTION_ID]?.accountId ?? '';
  const other = chatgptEligibility(
    {
      environment: 'user-installation',
      localCredentialStorage: true,
      principal: 'host-owner',
      workspace: 'deployment-1',
      deployment: 'deployment-1',
      state: createCredentialEligibilityStore(h.store),
      ...chatgptFailureRecords('chats'),
    },
    { account: () => accountId, revision: () => 0, readCredential: async () => 'unused' },
    CHATGPT_CONNECTION_ID,
  );
  await callBound(other, CHATGPT_CONNECTION_ID, 'direct', async () => {
    if (code !== undefined) throw new ProviderFailure(code);
    throw new Error('the other process failed');
  });
}

describe('the host eligibility policy over the plan (COR-3221)', () => {
  const usageLimit = () =>
    Object.assign(new Error('rate limited'), {
      status: 429,
      code: 'subscription_sharing_usage_limit_exceeded',
    });

  /** The plan's stream entry, called the way the host's runner calls it. */
  function streamOf(h: Awaited<ReturnType<typeof createHarness>>) {
    const definition = h.plan.hostProviders()[0]?.definition;
    if (definition?.stream === undefined) throw new Error('the plan declares no stream');
    const stream = definition.stream({ provider: 'chatgpt', model: 'gpt-5' }, undefined);
    return (extra: Partial<GenerateContext> = {}) =>
      stream({
        ...context(extra),
        streaming: { update: () => {}, messageId: 'message-1' },
      });
  }

  test('local sign-in works, the person is selected, and a call runs once with the plan token', async () => {
    const h = await createHarness({ policy: {} });
    const routes = chatgptRoutes(h.plan, () => undefined) as unknown as Record<
      string,
      Record<string, (request: Request) => Promise<Response>>
    >;

    // A browser that claims a mode or a hosted environment changes nothing: the host confirms both.
    const started = await routes['/host/chatgpt/sign-in']!['POST']!(
      new Request('http://host/host/chatgpt/sign-in?mode=hosted', {
        method: 'POST',
        headers: { 'x-interborough-mode': 'saas' },
      }),
    );
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    await h.browser(authorizationUrl);
    await h.plan.idle();

    expect(await h.signedIn()).toBe(true);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['available', 'available']);
    await h.generate()(context());
    expect(h.client.calls).toHaveLength(1);
    expect(h.client.calls[0]?.authorization).toBe(`Bearer ${await h.storedToken()}`);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('a failed call spends the selection durably: the next call, a restart and the list all refuse, with no key request', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    h.client.failure = usageLimit();

    const first = await h.failure(h.generate()(context()));
    expect(isOpenAIPlanError(first)).toBe(true);
    h.client.failure = undefined;
    const second = await h.failure(h.generate()(context()));

    expect(second).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'selection' });
    expect(h.client.calls).toHaveLength(1);
    expect(h.apiKeyRequests).toEqual([]);
    const status = await h.plan.status();
    expect(status).toMatchObject({ signedIn: false, denied: 'selection', planUse: 'granted' });
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);

    // A new plan over the same store: nothing was kept in the first one's memory.
    const restarted = h.makePlan();
    await restarted.refresh();
    expect(await restarted.status()).toMatchObject({ signedIn: false, denied: 'selection' });
    await restarted.close();

    // Signing in again is the new explicit selection, and only it re-arms the plan.
    await h.signInThroughBrowser();
    await h.generate()(context());
    expect(h.client.calls).toHaveLength(2);
    expect(await h.signedIn()).toBe(true);
    h.expectNoSecrets(first, second);
  });

  test('a server error spends the chats’ selection, and the token is still lent (COR-3257)', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    h.client.failure = Object.assign(new Error('the server failed'), { status: 500 });
    await h.failure(h.generate()(context()));

    expect(await h.plan.status()).toMatchObject({ signedIn: false, denied: 'selection' });
    expect(await h.plan.accessToken()).toBe(await h.storedToken());
  });

  test('a dropped connection may have been billed, so it spends the selection (COR-3257)', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    h.client.failure = new Error('the socket closed');
    await h.failure(h.generate()(context()));

    expect(await h.plan.status()).toMatchObject({ signedIn: false, denied: 'selection' });
  });

  test('a rejection that arrives after a new sign-in leaves the new one in use (COR-3257)', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const generate = h.generate();
    const release = Promise.withResolvers<void>();
    h.client.gate = release.promise;
    h.client.failure = Object.assign(new Error('unauthorized'), { status: 401 });
    const older = h.failure(generate(context()));
    await waitUntil(() => h.client.calls.length === 1, { message: 'the call to be sent' });
    await h.signInThroughBrowser();
    release.resolve();
    await older;

    h.client.gate = undefined;
    h.client.failure = undefined;
    await h.generate()(context());

    expect(await h.plan.status()).toMatchObject({ signedIn: true });
  });

  test('a call the person aborted is not a plan failure and records nothing', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const controller = new AbortController();
    h.client.failure = Object.assign(new Error('The operation was aborted.'), {
      name: 'AbortError',
    });
    controller.abort();

    await h.failure(h.generate()(context({ signal: controller.signal })));
    h.client.failure = undefined;
    await h.generate()(context());

    expect(await h.signedIn()).toBe(true);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('after a sign-out the call is refused before any request, and no key is tried', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const generate = h.generate();
    await h.plan.signOut();

    const error = await h.failure(generate(context()));

    // The policy let the read through and the read failed typed, as it does without a policy.
    expect(isOpenAIPlanError(error)).toBe(true);
    expect(error).toMatchObject({ kind: 'token-unavailable' });
    expect(h.client.calls).toHaveLength(0);
    expect(h.apiKeyRequests).toEqual([]);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);
  });

  test('a host whose home cannot keep a local credential offers nothing, even with the plan declared', async () => {
    const h = await createHarness({ policy: { localCredentialStorage: false } });

    expect(await h.plan.status()).toMatchObject({ available: false, reason: 'deployment' });
    expect(await rejectionOf(h.plan.startSignIn())).toMatchObject({ reason: 'deployment' });
    expect(h.listeners).toHaveLength(0);
    expect(h.chatgptRows()).toEqual([]);
  });

  test('a home signed in before the policy has no selection: denied until the person signs in again, and no list is fetched meanwhile', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    // A home signed in before the policy saved no selection.
    const state = await h.store.read('eligibility-state');
    await h.store.write(
      'eligibility-state',
      { version: 1, generation: 0, blocked: {}, selections: {} },
      state?.revision,
    );
    const listsBefore = h.modelRequests.length;

    const adopted = h.makePlan(h.store, {});
    await adopted.refresh();
    const status = await adopted.status();
    await adopted.refresh();

    expect(status).toMatchObject({ signedIn: false, planUse: 'granted', denied: 'selection' });
    expect(adopted.hostProviders()[0]?.signedIn).toBe(false);
    // Denied, the plan reads no token for the list and sends nothing to the vendor.
    expect(h.modelRequests).toHaveLength(listsBefore);
    expect(h.client.calls).toHaveLength(0);
    expect(h.apiKeyRequests).toEqual([]);
    await adopted.close();
  });

  test('a selection that cannot be recorded leaves nothing signed in: the credential is revoked and cleared', async () => {
    const h = await createHarness({
      policy: {},
      wrapStore: (inner) => ({
        ...inner,
        write: async (key, value, expectedRevision) => {
          if (value !== null && typeof value === 'object' && 'selections' in value) {
            throw new Error('the eligibility record cannot be written');
          }
          return inner.write(key, value, expectedRevision);
        },
      }),
    });

    await h.signInThroughBrowser();

    expect(await h.signedIn()).toBe(false);
    expect(await h.plan.status()).toMatchObject({ attempt: { outcome: 'failed' } });
    // Revoked and marked signed out, not left holding a credential nothing can select.
    expect(await h.valueOf(CHATGPT_ACCOUNT_KEY)).toMatchObject({ signedOut: true });
    // The issuer was told, and the stored credential holds no tokens: nothing live is left.
    expect(h.issuer.revokedTokens).toHaveLength(1);
    expect(await h.valueOf('issued-client-1')).toMatchObject({ tokens: null });
    const status = await h.plan.status();
    expect(status.planUse === undefined || status.planUse === 'granted').toBe(true);
    expect(h.chatgptRows().every((row) => row.availability === 'unavailable')).toBe(true);
    expect(h.client.calls).toHaveLength(0);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('a selection spent between discovery and dispatch stops the call before any request, with no key tried', async () => {
    let hold: Promise<void> | undefined;
    let held = 0;
    const h = await createHarness({
      policy: {},
      wrapStore: (inner) => ({
        ...inner,
        read: async (key) => {
          if (key === CHATGPT_ACCOUNT_KEY && hold !== undefined && held === 0) {
            held += 1;
            await hold;
          }
          return inner.read(key);
        },
      }),
    });
    await h.signInThroughBrowser();
    const generate = h.generate();
    const release = Promise.withResolvers<void>();
    hold = release.promise;

    // The call is discovered eligible and waits at the token read.
    const inFlight = h.failure(generate(context()));
    await waitUntil(() => held === 1, { message: 'the token read to start' });
    // Another host process over the same store records a failure for this scope.
    await spendElsewhere(h);
    release.resolve();
    const error = await inFlight;

    expect(error).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'selection' });
    expect(h.client.calls).toHaveLength(0);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('the stream entry is gated like the generate entry: a removed entitlement makes no request and tries no key', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();
    const stream = streamOf(h);
    await stream();
    expect(h.client.calls).toHaveLength(1);

    await spendElsewhere(h);
    const error = await h.failure(stream());

    expect(error).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'selection' });
    expect(h.client.calls).toHaveLength(1);
    expect(h.apiKeyRequests).toEqual([]);
  });

  test('another local runtime asking for the token is judged as a harness: allowed it gets the token, denied it gets none', async () => {
    const h = await createHarness({ policy: {} });
    await h.signInThroughBrowser();

    expect(await h.plan.accessToken()).toBe(await h.storedToken());

    // Another failure stops the chats and not the runtime the token is lent to.
    await spendElsewhere(h);
    expect(await h.plan.accessToken()).toBe(await h.storedToken());

    // A spent selection runs no further call, so the rejection is of a new one.
    await h.signInThroughBrowser();
    await spendElsewhere(h, 'reauthorize');
    const error = await rejectionOf(h.plan.accessToken());
    expect(error).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'selection' });
    expect(serialize(error)).not.toContain(await h.storedToken());
  });

  test('the workload is read from the host by the run id of the call, on both entries, never from the caller', async () => {
    const asked: Array<string | undefined> = [];
    const h = await createHarness({
      policy: {
        workload: async (runId) => {
          asked.push(runId);
          return 'scheduled';
        },
      },
    });
    await h.signInThroughBrowser();

    await h.generate()(context({ runId: 'run-1' }));
    await streamOf(h)({ runId: 'run-2' });
    await h.generate()(context());

    expect(asked).toEqual(['run-1', 'run-2', undefined]);
    expect(h.client.calls).toHaveLength(3);
  });

  test('a host that cannot connect lists no provider at all, where a local one lists the plan', async () => {
    const hosted = await createHarness({ policy: { localCredentialStorage: false } });
    await hosted.plan.refresh();
    expect(hosted.plan.hostProviders()).toEqual([]);

    const local = await createHarness({ policy: {} });
    await local.signInThroughBrowser();
    expect(local.plan.hostProviders()).toHaveLength(1);
  });
});

describe('a request refused before it was sent (COR-3248 AC3)', () => {
  const tryAgain = 'Your ChatGPT plan could not be checked just now. Try again.';

  /** A store whose next read of the armed key fails, once: every later read of it works. */
  function failingReads() {
    const armed = { key: undefined as string | undefined };
    return {
      armed,
      wrapStore: (inner: HomeSignInStore): HomeSignInStore => ({
        ...inner,
        read: async (key) => {
          if (armed.key === key) {
            armed.key = undefined;
            throw new Error('the store could not be read');
          }
          return inner.read(key);
        },
      }),
    };
  }

  /** A tool registry that acts between the call's admission and its request's. */
  function between(act: () => Promise<void> | void) {
    const toolbox = createToolbox([]);
    const original = toolbox.toOpenAIResponsesTools.bind(toolbox);
    toolbox.toOpenAIResponsesTools = async () => {
      await act();
      return original();
    };
    return context({ toolbox });
  }

  async function signedInHarness() {
    const reads = failingReads();
    const h = await createHarness({ policy: {}, wrapStore: reads.wrapStore });
    await h.signInThroughBrowser();
    return { h, armed: reads.armed };
  }

  test('state that cannot be read between the admission and the send asks to try again and spends nothing', async () => {
    const { h, armed } = await signedInHarness();
    const generate = h.generate();

    const error = await h.failure(
      generate(
        between(() => {
          armed.key = 'eligibility-state';
        }),
      ),
    );

    expect(armed.key).toBeUndefined();
    expect(error).toMatchObject({ message: tryAgain });
    expect(h.client.calls).toEqual([]);
    expect(h.apiKeyRequests).toEqual([]);
    await generate(context());
    expect(h.client.calls).toHaveLength(1);
  });

  test('state that cannot be read before the call asks to try again and spends nothing', async () => {
    const { h, armed } = await signedInHarness();
    const generate = h.generate();
    armed.key = 'eligibility-state';

    const error = await h.failure(generate(context()));

    expect(armed.key).toBeUndefined();
    expect(error).toMatchObject({ message: tryAgain });
    expect(h.client.calls).toEqual([]);
    expect(h.apiKeyRequests).toEqual([]);
    await generate(context());
    expect(h.client.calls).toHaveLength(1);
  });

  test('a credential that cannot be read between the admission and the send asks to try again and spends nothing', async () => {
    const { h, armed } = await signedInHarness();
    const generate = h.generate();
    const pointer = (await h.valueOf(CHATGPT_ACCOUNT_KEY)) as { clientId: string };

    const error = await h.failure(
      generate(
        between(() => {
          armed.key = pointer.clientId;
        }),
      ),
    );

    expect(armed.key).toBeUndefined();
    expect(error).toMatchObject({ message: tryAgain });
    expect(h.client.calls).toEqual([]);
    expect(h.apiKeyRequests).toEqual([]);
    await generate(context());
    expect(h.client.calls).toHaveLength(1);
  });

  test('a sign-out between the admission and the send asks to sign in again, with no request', async () => {
    const { h } = await signedInHarness();
    const generate = h.generate();

    const error = await h.failure(generate(between(() => h.plan.signOut().then(() => undefined))));

    expect(chatgptRunFailure((error as Error).message)).toBe('sign-in-again');
    expect(h.client.calls).toEqual([]);
    expect(h.apiKeyRequests).toEqual([]);
    expect(chatgptRunFailure(((await h.failure(generate(context()))) as Error).message)).toBe(
      'sign-in-again',
    );
  });

  test('a new sign-in between the admission and the send asks to try again and is not spent', async () => {
    const { h } = await signedInHarness();
    const generate = h.generate();

    const error = await h.failure(generate(between(() => h.signInThroughBrowser())));

    expect(error).toMatchObject({ message: tryAgain });
    expect(h.client.calls).toEqual([]);
    expect(h.apiKeyRequests).toEqual([]);
    await generate(context());
    expect(h.client.calls).toHaveLength(1);
  });

  test('a selection spent between the admission and the send asks to sign in again and stays spent', async () => {
    const { h } = await signedInHarness();
    const generate = h.generate();

    const error = await h.failure(generate(between(() => spendElsewhere(h))));

    expect(chatgptRunFailure((error as Error).message)).toBe('sign-in-again');
    expect(h.client.calls).toEqual([]);
    expect(h.apiKeyRequests).toEqual([]);
    expect(await h.failure(generate(context()))).toMatchObject({ explanation: 'selection' });
    expect(h.client.calls).toEqual([]);
  });

  test('a plan at its limit keeps its models listed, and a turn on it is still refused (COR-3255 row 05d)', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    h.client.failure = Object.assign(new Error('rate limited'), {
      status: 429,
      code: 'subscription_sharing_usage_limit_exceeded',
    });
    await h.failure(h.generate()(context()));
    await h.plan.idle();

    // What the pages and pickers are sent, not what the plan would answer if asked again.
    const published = await h.manager.snapshot();
    expect(await h.plan.status()).toMatchObject({ issue: 'usage-limit', denied: 'selection' });
    expect(published.providers.find(({ name }) => name === 'chatgpt')).toMatchObject({
      connected: false,
      showModelsWhenUnavailable: true,
    });
    expect(
      published.models.filter(({ provider }) => provider === 'chatgpt').map(({ model }) => model),
    ).toEqual(['gpt-5', 'gpt-5-mini']);
    expect(h.chatgptRows().map(({ availability }) => availability)).toEqual([
      'unavailable',
      'unavailable',
    ]);
    expect(h.chatgptRows().every((row) => row.showWhileUnavailable === true)).toBe(true);

    h.client.failure = undefined;
    const sent = h.client.calls.length;
    await h.failure(h.generate()(context()));
    expect(h.client.calls).toHaveLength(sent);
  });

  test('a host restart keeps a spent plan’s models listed, though the limit is forgotten (COR-3255 row 05d)', async () => {
    const h = await createHarness();
    await h.signInThroughBrowser();
    h.client.failure = Object.assign(new Error('rate limited'), {
      status: 429,
      code: 'subscription_sharing_usage_limit_exceeded',
    });
    await h.failure(h.generate()(context()));
    await h.plan.close();

    const restarted = h.makePlan();
    try {
      await restarted.refresh();
      const status = await restarted.status();
      expect(status).toMatchObject({ signedIn: false, denied: 'selection' });
      expect(status.issue).toBeUndefined();
      const [provider] = restarted.hostProviders();
      expect(provider).toMatchObject({ signedIn: false, showModelsWhenUnavailable: true });
      expect(
        provider?.rows.map(({ model, availability, showWhileUnavailable }) => ({
          model,
          availability,
          showWhileUnavailable,
        })),
      ).toEqual([
        { model: 'gpt-5', availability: 'unavailable', showWhileUnavailable: true },
        { model: 'gpt-5-mini', availability: 'unavailable', showWhileUnavailable: true },
      ]);
    } finally {
      await restarted.close();
    }
  });

  test('a call blocked by the usage limit another call just met names the limit', async () => {
    const { h } = await signedInHarness();
    const generate = h.generate();
    const release = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const waiting = h.failure(
      generate(
        between(() => {
          held.resolve();
          return release.promise;
        }),
      ),
    );
    await held.promise;
    h.client.failure = Object.assign(new Error('rate limited'), {
      status: 429,
      code: 'subscription_sharing_usage_limit_exceeded',
    });
    await h.failure(generate(context()));
    release.resolve();

    expect(chatgptRunFailure(((await waiting) as Error).message)).toBe('usage-limit');
    expect(h.client.calls).toHaveLength(1);
    expect(h.apiKeyRequests).toEqual([]);
  });
});

describe('a call for a member (COR-3235)', () => {
  test('a refusal at the send is a permission refusal: nothing sent, spent or republished', async () => {
    const permit = { allowed: true };
    let hold: Promise<void> | undefined;
    let held = 0;
    const h = await createHarness({
      policy: {},
      mayUse: async () => permit.allowed,
      wrapStore: (inner) => ({
        ...inner,
        read: async (key) => {
          if (key === CHATGPT_ACCOUNT_KEY && hold !== undefined && held === 0) {
            held += 1;
            await hold;
          }
          return inner.read(key);
        },
      }),
    });
    await h.signInThroughBrowser();
    const generate = h.generate();
    const release = Promise.withResolvers<void>();
    hold = release.promise;

    // The permit ends while the admitted call waits at the token read.
    const inFlight = h.failure(generate(context()));
    await waitUntil(() => held === 1, { message: 'the token read to start' });
    permit.allowed = false;
    release.resolve();
    const error = await inFlight;

    expect(error).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'permission' });
    expect(h.client.calls).toEqual([]);
    permit.allowed = true;
    await generate(context());
    expect(h.client.calls).toHaveLength(1);
  });

  test('a member refused from the start is told so, and nothing is sent', async () => {
    const permit = { allowed: false };
    const reads = { account: 0 };
    const h = await createHarness({
      policy: {},
      mayUse: async () => permit.allowed,
      wrapStore: (inner) => ({
        ...inner,
        read: async (key) => {
          if (key === CHATGPT_ACCOUNT_KEY) reads.account += 1;
          return inner.read(key);
        },
      }),
    });
    await h.signInThroughBrowser();
    await h.plan.idle();
    const generate = h.generate();
    const before = { account: reads.account, replaced: h.replaced.length };

    const error = await h.failure(generate(context()));
    await h.plan.idle();

    expect(error).toMatchObject({ name: 'ChatgptEligibilityError', explanation: 'permission' });
    expect(h.client.calls).toEqual([]);
    expect({ account: reads.account, replaced: h.replaced.length }).toEqual(before);
    expect(await h.signedIn()).toBe(true);
    permit.allowed = true;
    await h.generate()(context());
    expect(h.client.calls).toHaveLength(1);
  });

  test('a sign-in the gate cannot record is revoked and leaves nobody signed in', async () => {
    const h = await createHarness({
      policy: {},
      onSignedIn: async () => {
        throw new Error('the record is unreadable');
      },
    });
    await h.signInThroughBrowser();

    expect(await h.signedIn()).toBe(false);
    expect(h.issuer.revokedTokens).toHaveLength(1);
  });
});

type Gate = Parameters<NonNullable<ChatgptPlanOptions['onSignedIn']>>;

const GATE_WORKSPACE = 'workspace-1';
const gateMembers = ['admin', 'other-admin'].map((actorId) => ({
  version: 1 as const,
  workspaceId: GATE_WORKSPACE,
  actorId,
  actorKind: 'user' as const,
  owner: `team:${actorId}`,
  membershipRevision: 'revision-1',
  capabilities: ['workspace:use' as const, 'workspace:manage' as const],
}));

/**
 * A plan whose sign-ins are recorded by the connection gate, wired through its `onSignedIn` as
 * `host.ts` wires it. `readBack.with` stands in for the read of the saved credential.
 */
async function gatedHarness(shared: boolean) {
  const reads = readBarriers();
  const writes = writeHooks();
  const readBack: { with?: ((saved: Gate[1]) => ReturnType<Gate[1]>) | undefined } = {};
  const gate: { onSignedIn?: ChatgptPlanOptions['onSignedIn'] } = {};
  const h = await createHarness({
    policy: {},
    wrapStore: (inner) => writes.wrapStore(reads.wrapStore(inner)),
    onSignedIn: (attemptId, saved) =>
      gate.onSignedIn!(attemptId, () =>
        readBack.with === undefined ? saved() : readBack.with(saved),
      ),
  });
  // The gate's own records are bound to the home's owner, as the host's are.
  const sharingStore = createSealedCredentialStore({
    records: createFakeRecordStore('versioned').records,
    keys: h.keys,
    workspaceId: GATE_WORKSPACE,
  });
  const registry = createConnectionRegistry({
    store: sharingStore,
    workspaceId: GATE_WORKSPACE,
    ownerId: 'anonymous:local',
    audience: 'deployment-1',
  });
  await registry.ensure(PLAN_CONNECTION_SOURCE);
  const connections = createHostConnections({
    credentials: { registry, sharingStore },
    workspaceId: GATE_WORKSPACE,
    shared,
    directory: () => ({
      workspaceId: GATE_WORKSPACE,
      resolveMembership: async () => null,
      resolveOwnerMembership: async (owner) =>
        gateMembers.find((member) => member.owner === owner) ?? null,
    }),
    runOwner: async () => undefined,
    contributorsOf: async () => ({ known: false }),
    contributorsOfContext: async () => ({ known: false }),
    recordRunRefusal: () => undefined,
    plan: () => h.plan,
  });
  gate.onSignedIn = connections.planOptions.onSignedIn;
  const routes = connections.routes({
    authority: {
      authenticate: async (request) =>
        ({
          method: 'api-key',
          principal: {
            workspace: gateMembers.find(
              (member) => member.actorId === request.headers.get('x-actor'),
            ),
          },
        }) as unknown as Awaited<
          ReturnType<Parameters<typeof connections.routes>[0]['authority']['authenticate']>
        >,
    },
    signOut: () => h.plan.signOut(),
    disconnectProvider: async () => undefined,
    refuse: () => undefined,
    refuseWrites: () => undefined,
  }) as unknown as Record<string, Record<string, (request: Request) => Promise<Response>>>;

  /** Asks for `actor`'s sign-in through the plan's route, and returns the page to open. */
  async function ask(actor: string): Promise<string> {
    const response = await routes['/host/chatgpt/sign-in']!['POST']!(
      new Request('http://127.0.0.1/host/chatgpt/sign-in', {
        method: 'POST',
        headers: { 'x-actor': actor },
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { authorizationUrl: string }).authorizationUrl;
  }
  /** `admin`'s sign-in, start to finish. */
  async function signIn(): Promise<void> {
    await h.browser(await ask('admin'));
    await h.plan.idle();
  }
  const sharingKey = credentialKeyOf({
    ownerId: 'anonymous:local',
    workspaceId: GATE_WORKSPACE,
    provider: 'connection-sharing',
    connectionId: 'sharing',
  });
  /** The next read of the saved credential that the gate asks for fails. */
  const unreadable = () => {
    readBack.with = async (saved) => {
      readBack.with = undefined;
      const failing = reads.hold(CHATGPT_ACCOUNT_KEY);
      const answered = saved();
      await failing.reached;
      failing.fail();
      return answered;
    };
  };

  return {
    h,
    reads,
    writes,
    readBack,
    connections,
    planId: registry.idOf(PLAN_CONNECTION_SOURCE),
    ask,
    signIn,
    unreadable,
    sharingStore,
    sharingKey,
    async record(): Promise<unknown> {
      const stored = await sharingStore.read(sharingKey);
      return stored?.value;
    },
  };
}

/** Nothing was revoked or signed out. */
async function expectKept(h: Awaited<ReturnType<typeof createHarness>>): Promise<void> {
  expect(h.issuer.revokedTokens).toEqual([]);
  expect(await h.valueOf(CHATGPT_ACCOUNT_KEY)).not.toMatchObject({ signedOut: true });
}

describe('a sign-in under the connection gate (COR-3255 AC4 and AC5)', () => {
  test('a first read of the account that fails does not stop the sign-in', async () => {
    const { h, reads, writes, signIn } = await gatedHarness(false);
    writes.after(CHATGPT_ACCOUNT_KEY, () => {
      const failing = reads.hold(CHATGPT_ACCOUNT_KEY);
      void failing.reached.then(failing.fail);
    });
    await signIn();

    await expectKept(h);
    expect(await h.plan.status()).toMatchObject({
      signedIn: true,
      attempt: { outcome: 'completed' },
    });
  });

  test('a read-back that cannot tell revokes nothing, records nothing, and signing in again completes', async () => {
    const { h, signIn, unreadable, record } = await gatedHarness(false);
    unreadable();
    await signIn();

    await expectKept(h);
    expect(await h.valueOf(ELIGIBILITY_KEY)).toBeUndefined();
    expect(await record()).toBeUndefined();
    // The saved account shows once it reads again.
    expect(await h.plan.status()).toMatchObject({
      planUse: 'granted',
      attempt: { outcome: 'failed' },
    });

    await signIn();
    expect(await h.plan.status()).toMatchObject({
      signedIn: true,
      attempt: { outcome: 'completed' },
    });
  });

  test('after a sign-out, a read-back that cannot tell ends the attempt failed with the plan usable', async () => {
    const g = await gatedHarness(false);
    await g.signIn();
    await g.h.plan.signOut();
    g.unreadable();
    await g.signIn();

    // The earlier choice of the plan stands, so the saved account is connected: the row must not
    // say at the same time that the sign-in did not finish.
    expect(await g.h.plan.status()).toMatchObject({
      signedIn: true,
      attempt: { outcome: 'failed' },
    });
  });

  test('with no earlier holder in a shared workspace, leaves the plan held by nobody until signed in again', async () => {
    const g = await gatedHarness(true);
    g.unreadable();
    await g.signIn();

    await expectKept(g.h);
    expect(await g.record()).toBeUndefined();
    expect(await g.h.valueOf(ELIGIBILITY_KEY)).toBeUndefined();
    expect(await g.connections.access.mayUse(g.planId, 'team:admin')).toBe(false);

    await g.signIn();
    expect(await g.record()).toMatchObject({ owners: [{ owner: 'team:admin', ended: false }] });
  });

  test('a re-sign-in by the current holder keeps the plan theirs', async () => {
    const g = await gatedHarness(true);
    await g.signIn();
    const before = { record: await g.record(), selection: await g.h.valueOf(ELIGIBILITY_KEY) };
    g.unreadable();
    await g.signIn();

    // The one revocation is of the sign-in this one replaced.
    expect(g.h.issuer.revokedTokens).toHaveLength(1);
    expect(await g.h.valueOf(CHATGPT_ACCOUNT_KEY)).not.toMatchObject({ signedOut: true });
    expect({ record: await g.record(), selection: await g.h.valueOf(ELIGIBILITY_KEY) }).toEqual(
      before,
    );
    expect(await g.h.plan.status()).toMatchObject({
      planUse: 'granted',
      attempt: { outcome: 'failed' },
    });

    await g.signIn();
    expect(await g.h.plan.status()).toMatchObject({
      signedIn: true,
      attempt: { outcome: 'completed' },
    });
  });

  test('a read-back that two credential changes overtake is unknown, not gone', async () => {
    const g = await gatedHarness(false);
    const { h, reads } = g;
    g.readBack.with = async (saved) => {
      g.readBack.with = undefined;
      const first = reads.hold(CHATGPT_ACCOUNT_KEY);
      const answered = saved();
      await first.reached;
      await h.plan.signOut();
      // Held once the first answer is in and is being judged, to hold the read made again.
      const judging = reads.hold(ELIGIBILITY_KEY);
      first.release();
      await judging.reached;
      const next = reads.hold(CHATGPT_ACCOUNT_KEY);
      judging.release();
      await next.reached;
      // The second sign-in's own load is held too, so nothing newer answers for the first.
      const loading = Promise.withResolvers<ReturnType<typeof reads.hold>>();
      g.writes.after(CHATGPT_ACCOUNT_KEY, () => loading.resolve(reads.hold(CHATGPT_ACCOUNT_KEY)));
      const started = await h.plan.startSignIn();
      await h.browser(started.authorizationUrl);
      const load = await loading.promise;
      await load.reached;
      next.release();
      const held = await answered;
      load.release();
      return held;
    };
    await g.signIn();
    await h.plan.idle();

    // The one revocation is the sign-out's: the sign-in after it is untouched and completes.
    expect(h.issuer.revokedTokens).toHaveLength(1);
    expect(await h.plan.status()).toMatchObject({
      signedIn: true,
      attempt: { outcome: 'completed' },
    });
  });

  test.each([
    ['another member signed in', 'read back'],
    ['another member signed in', 'not read back'],
    ['the sharing record cannot be read', 'read back'],
    ['the sharing record cannot be read', 'not read back'],
  ])(
    'is refused and revoked when %s since it began, with the credential %s',
    async (change, readBack) => {
      const g = await gatedHarness(true);
      const page = await g.ask('admin');
      if (change === 'another member signed in')
        await g.connections.access.claim(g.planId, 'team:other-admin');
      else await g.sharingStore.write(g.sharingKey, { version: 2 }, undefined);
      const before = await g.record();
      if (readBack === 'not read back') g.unreadable();
      await g.h.browser(page);
      await g.h.plan.idle();

      expect(g.h.issuer.revokedTokens).toHaveLength(1);
      expect(await g.h.valueOf(CHATGPT_ACCOUNT_KEY)).toMatchObject({ signedOut: true });
      expect(await g.record()).toEqual(before);
      expect(await g.h.valueOf(ELIGIBILITY_KEY)).toBeUndefined();
      expect(await g.h.plan.status()).toMatchObject({ attempt: { outcome: 'failed' } });
    },
  );
});
