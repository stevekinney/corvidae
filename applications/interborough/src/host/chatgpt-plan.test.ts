/**
 * COR-3127 AC3 to AC6 and AC8: the host's ChatGPT plan end to end, but for the processes: the
 * package's fake issuer, a real loopback listener, an injected streaming client that records each
 * `Authorization` header, and the real provider manager over an in-memory home. Every call goes
 * through `generateFor`, because that is where a signed-out model is refused.
 */
import { resolveProviderGenerate } from '@lostgradient/bureau';
import { ChatgptSignInError, createChatgptSignIn } from '@lostgradient/chatgpt-sign-in';
import { startLoopbackListener } from '@lostgradient/chatgpt-sign-in/loopback-listener';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import {
  isOpenAIPlanError,
  openAIResponsesRows,
  openAIRows,
  openaiProvider,
  type OpenAIResponsesStreamingClient,
} from '@lostgradient/operative-openai';
import type { GenerateContext } from '@lostgradient/operative/provider-kit';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Conversation } from 'conversationalist';

import { createChatgptCredentialStore } from './chatgpt-credential-store.ts';
import { CHATGPT_ACCOUNT_KEY, createChatgptPlan } from './chatgpt-plan.ts';
import { createProviderManager } from './provider-manager.ts';
import { memoryHome } from './tool-source-memory-home.test-support.ts';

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
async function* answer(text: string) {
  yield { type: 'response.output_text.delta', delta: text };
  const item = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  yield { type: 'response.output_item.done', output_index: 0, item };
  yield {
    type: 'response.completed',
    response: {
      id: 'response-1',
      status: 'completed',
      output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  };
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

const harnesses: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

type HarnessOptions = {
  /** Wraps the credential store, to make a write fail the way a test says. */
  readonly wrapStore?: (
    store: ReturnType<typeof createChatgptCredentialStore>,
  ) => ReturnType<typeof createChatgptCredentialStore>;
};

async function createHarness(options: HarnessOptions = {}) {
  const clock = { time: START };
  const now = () => clock.time;
  const home = memoryHome('local');
  const keys = { current: await generateEncryptionKey() };
  const issuer = await createFakeIssuer({ now });
  const logged: string[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spyOn(console, method).mockImplementation((...values: unknown[]) => {
      logged.push(values.map(String).join(' '));
    });
  }

  // The sign-in package keeps a pending attempt in the store: the verifier is seen here.
  const verifiers: string[] = [];
  const baseStore = createChatgptCredentialStore({ bungalow: home.bungalow, keys, now });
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
  const planClient: OpenAIResponsesStreamingClient = {
    responses: {
      create: async (params, requestOptions) => {
        const headers = (requestOptions as { headers?: Record<string, string> } | undefined)
          ?.headers;
        client.calls.push({
          authorization: headers?.['Authorization'],
          params: params as Record<string, unknown>,
        });
        if (client.gate !== undefined) await client.gate;
        if (client.failure !== undefined) throw client.failure;
        return answer('Hello');
      },
    },
  };
  const modelRequests: Array<string | undefined> = [];
  const lifetime = Promise.withResolvers<void>();
  const listeners: Array<Awaited<ReturnType<typeof startLoopbackListener>>> = [];
  const listenerClosures: string[] = [];
  const makePlan = (planStore = store) =>
    createChatgptPlan({
      mode: 'local',
      store: planStore,
      issuerFetch: issuer.fetch,
      planFetch: async (_input, init) => {
        modelRequests.push(
          (init?.headers as Record<string, string> | undefined)?.['Authorization'],
        );
        return Response.json({ models: PLAN_MODELS });
      },
      planClient,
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
  async function browser(authorizationUrl: string): Promise<{ status: number; code: string }> {
    const url = new URL(authorizationUrl);
    const query = issuer.authorize(url);
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    const response = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
    return { status: response.status, code: query.get('code') ?? '' };
  }

  const codes: string[] = [];
  /** A sign-in, start to finish, through the real listener. */
  async function signInThroughBrowser(): Promise<void> {
    const { authorizationUrl } = await plan.startSignIn();
    codes.push((await browser(authorizationUrl)).code);
    await plan.idle();
  }

  const chatgptRows = () => manager.current().rows.filter((row) => row.provider === 'chatgpt');
  const generate = (model = 'gpt-5') => manager.generateFor({ provider: 'chatgpt', model });
  async function storedToken(): Promise<string> {
    const pointer = await store.read(CHATGPT_ACCOUNT_KEY);
    const clientId = (pointer?.value as { clientId: string }).clientId;
    const record = (await store.read(clientId))?.value as { tokens: { accessToken: string } };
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
    failure,
    expectNoSecrets,
    async close() {
      await plan.close();
      await apiKeyEndpoint.stop(true);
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

    expect((await h.store.read(CHATGPT_ACCOUNT_KEY))?.value).toEqual({
      version: 1,
      clientId: 'issued-client-1',
    });
    const record = (await h.store.read('issued-client-1'))?.value as
      { tokens: unknown } | undefined;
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
    expect((await h.plan.status()).pending).toBe(true);
    h.lifetime.resolve();
    await h.plan.idle();

    expect((await h.plan.status()).pending).toBe(false);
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

    expect(h.listenerClosures).toEqual(['listener_closed']);
    // The first window's browser finds nothing listening any more.
    expect(await h.browser(first.authorizationUrl).catch(() => 'refused')).toBe('refused');
    expect((await h.browser(second.authorizationUrl)).status).toBe(200);
    await h.plan.idle();

    expect((await h.plan.status()).signedIn).toBe(true);
    // Only the second attempt registered an account.
    expect(h.issuer.requestsTo('/oauth/token')).toHaveLength(1);
    expect(h.chatgptRows()).toHaveLength(2);
  });

  test('host restart with a pending attempt: nothing pending survives, the old state is refused, and a new start works', async () => {
    const h = await createHarness();
    const { authorizationUrl } = await h.plan.startSignIn();
    const oldCallback = h.issuer.authorize(new URL(authorizationUrl));
    await h.plan.close();

    // A new host process over the same home: the store, and the plan over it, start empty.
    const restartedStore = createChatgptCredentialStore({
      bungalow: h.home.bungalow,
      keys: h.keys,
      now: () => h.clock.time,
    });
    const restarted = h.makePlan(restartedStore);
    const refusal = await h.failure(
      createChatgptSignIn({
        store: restartedStore,
        fetch: h.issuer.fetch,
        applicationName: 'Test',
        now: () => h.clock.time,
      }).complete(oldCallback),
    );

    expect((await restarted.status()).pending).toBe(false);
    expect(refusal).toBeInstanceOf(ChatgptSignInError);
    expect((refusal as ChatgptSignInError).code).toBe('state_unknown');
    const started = await restarted.startSignIn();
    expect(new URL(started.authorizationUrl).searchParams.get('state')).not.toBeNull();
    expect((await restarted.status()).pending).toBe(true);
    await restarted.close();
    h.expectNoSecrets(refusal);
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
    const next = await h.failure(h.generate()(context()));

    for (const failed of [error, next]) {
      expect(isOpenAIPlanError(failed)).toBe(true);
      expect(failed).toMatchObject({ kind: 'token-unavailable', retryable: false });
      expect(((failed as Error).cause as ChatgptSignInError).code).toBe('sign_in_again');
    }
    // One request was ever made to the plan, and the key's endpoint saw none.
    expect(h.client.calls).toHaveLength(1);
    expect(h.apiKeyRequests).toEqual([]);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['unavailable', 'unavailable']);
    expect((await h.plan.status()).signedIn).toBe(false);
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
    expect((await h.plan.status()).signedIn).toBe(true);
    expect(h.chatgptRows().map((row) => row.availability)).toEqual(['available', 'available']);
    h.expectNoSecrets(result);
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
});
