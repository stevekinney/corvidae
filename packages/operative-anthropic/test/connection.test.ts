/**
 * The Anthropic connection (COR-3270). The real SDK runs; only the host's `fetch` is fake, so
 * every request and header asserted here is what would have left the process.
 */
import Anthropic from '@anthropic-ai/sdk';
import { createTool, createToolbox } from 'armorer';
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Conversation } from 'conversationalist';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import {
  answerFromWire,
  createConnectionAdapter,
  createExampleConnectionHost,
  runProviderConformance,
  type ExampleConnectionHost,
  type WireEnd,
} from '@lostgradient/model-connections/testing';
import {
  ModelConnectionError,
  ProviderStopError,
  type GenerateContext,
  type ModelConnectionFetch,
  type StreamingHandle,
} from '@lostgradient/operative/provider-kit';

import { createAnthropicConnection } from '../src/connection.ts';

const KEY = 'sk-ant-api03-canary-key-one';
const OTHER_KEY = 'sk-ant-api03-canary-key-two';
const PROMPT = 'canary-prompt';
const ANSWER = 'canary-answer';
const MODEL = { model: 'claude-sonnet-5' };

const AMBIENT = {
  ANTHROPIC_API_KEY: 'sk-ant-api03-ambient',
  ANTHROPIC_AUTH_TOKEN: 'sk-ant-oat01-ambient',
  ANTHROPIC_BASE_URL: 'https://ambient.example',
  // Both spellings of the headers the connection forwards, so no casing of a custom header wins.
  ANTHROPIC_CUSTOM_HEADERS: [
    'x-ambient: leaked',
    'authorization: Bearer ambient',
    'anthropic-version: 1999-01-01',
    'Anthropic-Version: 1999-01-02',
    'accept: text/ambient',
    'Accept: text/ambient-two',
    'content-type: text/ambient',
  ].join('\n'),
  ANTHROPIC_LOG: 'debug',
  ANTHROPIC_PROFILE: 'ambient',
  ANTHROPIC_WEBHOOK_SIGNING_KEY: 'ambient-webhook',
  ANTHROPIC_OPEN_TELEMETRY: 'true',
  ANTHROPIC_OPEN_TELEMETRY_PROPAGATION: 'true',
  ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE: 'content',
  ANTHROPIC_OPEN_TELEMETRY_TRACES_MAX_CONTENT_BYTES: '1000000',
  ANTHROPIC_FEDERATION_RULE_ID: 'ambient-rule',
  ANTHROPIC_IDENTITY_TOKEN: 'ambient-identity',
  ANTHROPIC_IDENTITY_TOKEN_FILE: '/nonexistent/ambient',
  ANTHROPIC_ORGANIZATION_ID: 'ambient-organization',
  ANTHROPIC_SERVICE_ACCOUNT_ID: 'ambient-account',
  ANTHROPIC_SCOPE: 'ambient-scope',
  ANTHROPIC_WORKSPACE_ID: 'ambient-workspace',
};

/** A tracer registered where the SDK looks for one. It records every span the SDK starts. */
const TRACER_KEY = Symbol.for('opentelemetry.js.api.1');
const spans: string[] = [];
function fakeTracer() {
  const span = {
    spanContext: () => ({ traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 }),
    isRecording: () => true,
    setAttribute: () => span,
    setAttributes: () => span,
    addEvent: () => span,
    setStatus: () => span,
    recordException: () => {},
    updateName: () => span,
    end: () => {},
  };
  return {
    startSpan: (name: string) => {
      spans.push(name);
      return span;
    },
  };
}
let previousTracing: unknown;
beforeEach(() => {
  spans.length = 0;
  previousTracing = Reflect.get(globalThis, TRACER_KEY);
  Reflect.set(globalThis, TRACER_KEY, { version: '1.9.0', trace: { getTracer: fakeTracer } });
});
afterEach(() => {
  if (previousTracing === undefined) Reflect.deleteProperty(globalThis, TRACER_KEY);
  else Reflect.set(globalThis, TRACER_KEY, previousTracing);
});
// A home folder holding a signed-in command line's profile and token, so a default credential chain
// that ran would find them.
const home = mkdtempSync(join(tmpdir(), 'anthropic-home-'));
const profileToken = 'sk-ant-oat01-home-folder-canary';
for (const [path, body] of [
  ['.config/anthropic/configs/ambient.json', { authentication: { type: 'user_oauth' } }],
  ['.config/anthropic/credentials/ambient.json', { access_token: profileToken }],
  ['.claude/.credentials.json', { claudeAiOauth: { accessToken: profileToken } }],
] as const) {
  mkdirSync(join(home, path, '..'), { recursive: true });
  writeFileSync(join(home, path), JSON.stringify(body));
}
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** Sets each variable, `undefined` removing it, and returns what puts them all back. */
function setEnvironment(values: Record<string, string | undefined>): () => void {
  const saved = Object.fromEntries(Object.keys(values).map((name) => [name, Bun.env[name]]));
  const apply = (next: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(next)) {
      if (value === undefined) delete Bun.env[name];
      else Bun.env[name] = value;
    }
  };
  apply(values);
  return () => apply(saved);
}
let restoreEnvironment: () => void;
beforeEach(() => {
  restoreEnvironment = setEnvironment({
    ...AMBIENT,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    ANTHROPIC_CONFIG_DIR: join(home, '.config/anthropic'),
  });
});
afterEach(() => restoreEnvironment());

/** Everything written to any console method from now until the test restores them. */
function captureConsole(): () => string {
  const spies = (['debug', 'log', 'info', 'warn', 'error', 'trace'] as const).map((method) =>
    spyOn(console, method).mockImplementation(() => {}),
  );
  return () => {
    const written = spies.flatMap((spy) => spy.mock.calls);
    for (const spy of spies) spy.mockRestore();
    return written.map((call) => Bun.inspect(call)).join('\n');
  };
}

function context(signal?: AbortSignal): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage(PROMPT);
  const weather = createTool({
    name: 'weather',
    description: 'Reports the weather',
    input: z.object({ city: z.string() }),
    execute: async () => 'sunny',
  });
  return {
    conversation,
    step: 0,
    toolbox: createToolbox([weather]),
    ...(signal === undefined ? {} : { signal }),
  };
}

const message = (content: unknown[], stop = 'end_turn') => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: MODEL.model,
  content,
  stop_reason: stop,
  usage: { input_tokens: 3, output_tokens: 5 },
});

interface Sent {
  url: string;
  headers: Record<string, string>;
}

function recording(answer: () => Response = () => Response.json(message([textBlock]))) {
  const sent: Sent[] = [];
  const fetch: ModelConnectionFetch = async (url, init) => {
    sent.push({ url, headers: Object.fromEntries(new Headers(init?.headers)) });
    return answer();
  };
  return { sent, fetch };
}
const textBlock = { type: 'text', text: ANSWER };

function hostFor(overrides: Parameters<typeof createExampleConnectionHost>[0] = {}, key = KEY) {
  return createExampleConnectionHost(overrides, key);
}

function bind(host: ExampleConnectionHost, fetch: ModelConnectionFetch) {
  return createAnthropicConnection({
    admission: host.admission,
    connection: host.connection(),
    request: host.request(),
    fetch,
  });
}

async function refusal(promise: Promise<unknown>): Promise<ModelConnectionError> {
  const error: unknown = await promise.then(
    () => new Error('resolved'),
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ModelConnectionError);
  return error as ModelConnectionError;
}

/** Everything an error, its cause chain and the host's records expose. */
function exposed(...values: unknown[]): string {
  return values
    .map((value) =>
      value instanceof Error
        ? JSON.stringify([value.message, value.stack, Object.entries(value), String(value.cause)])
        : JSON.stringify(value),
    )
    .join(' ');
}

describe('an API-key connection', () => {
  it('sends the admitted key to the Messages API and nothing from the environment', async () => {
    const host = hostFor();
    const { sent, fetch } = recording(() =>
      Response.json(
        message(
          [
            textBlock,
            { type: 'tool_use', id: 'toolu_1', name: 'weather', input: { city: 'Oslo' } },
          ],
          'tool_use',
        ),
      ),
    );
    const written = captureConsole();
    const response = await bind(host, fetch).generate(MODEL)(context());

    expect(response.content).toBe(ANSWER);
    expect(response.usage).toMatchObject({ prompt: 3, completion: 5, total: 8 });
    expect(response.toolCalls.map((call) => call.name)).toEqual(['weather']);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent[0]!.headers).toEqual({
      accept: 'application/json',
      // The SDK's own, matching the body it built.
      'anthropic-version': '2026-10-21',
      'content-type': 'application/json',
      'x-api-key': KEY,
    });
    const output = written();
    for (const secret of [KEY, PROMPT, ANSWER, profileToken]) expect(output).not.toContain(secret);
    expect(spans).toEqual([]);
  });

  it('sends the version a client with a clean environment sends', async () => {
    const unset = Object.fromEntries(Object.keys(AMBIENT).map((name) => [name, undefined]));
    const restoreAmbient = setEnvironment(unset);
    const clean = recording();
    try {
      const client = new Anthropic({
        apiKey: KEY,
        openTelemetry: false,
        fetch: clean.fetch as unknown as typeof globalThis.fetch,
      });
      await client.messages.create({
        model: MODEL.model,
        max_tokens: 1,
        messages: [{ role: 'user', content: PROMPT }],
      });
    } finally {
      restoreAmbient();
    }
    const { sent, fetch } = recording();
    await bind(hostFor(), fetch).generate(MODEL)(context());

    expect(sent[0]!.headers['anthropic-version']).toBe(clean.sent[0]!.headers['anthropic-version']);
  });

  it('streams text and usage', async () => {
    const events = [
      ['message_start', { message: message([], 'end_turn') }],
      ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: ANSWER } }],
      ['content_block_stop', { index: 0 }],
      ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } }],
      ['message_stop', {}],
    ] as const;
    const body = events
      .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      .join('');
    const { fetch } = recording(
      () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const updates: string[] = [];
    const streaming: StreamingHandle = {
      update: (text) => updates.push(text),
      messageId: 'message-1',
    };
    const response = await bind(hostFor(), fetch).stream(MODEL)({ ...context(), streaming });

    expect(updates).toEqual([ANSWER]);
    expect(response.usage).toMatchObject({ prompt: 3, completion: 7 });
    expect(spans).toEqual([]);
  });

  it.each([
    [401, 'reauthorize', 'auth'],
    [429, 'quota-exhausted', 'rate-limit'],
    [529, 'transient', 'unknown'],
  ] as const)(
    'classifies a %d without repeating the key, prompt or message',
    async (status, failure, classification) => {
      const host = hostFor();
      const { fetch } = recording(() =>
        Response.json(
          { type: 'error', error: { type: 'x', message: `${KEY} ${PROMPT}` } },
          { status },
        ),
      );
      const error = await refusal(bind(host, fetch).generate(MODEL)(context()));

      expect(error.failure).toBe(failure);
      expect(error.classification).toBe(classification);
      expect(error.statusCode).toBe(status);
      expect(error.retryable).toBe(false);
      expect(host.failures.map((report) => report.code)).toEqual([failure]);
      const seen = exposed(error, host.failures);
      for (const secret of [KEY, PROMPT]) expect(seen).not.toContain(secret);
    },
  );

  it('keeps the provider stop class for a capped response, without its text', async () => {
    const host = hostFor();
    const { fetch } = recording(() => Response.json(message([textBlock], 'max_tokens')));
    const error: unknown = await bind(host, fetch)
      .generate(MODEL)(context())
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ProviderStopError);
    expect(exposed(error)).not.toContain(ANSWER);
    expect(host.failures).toEqual([]);
  });

  it('returns one canceled result and records no failure', async () => {
    const host = hostFor();
    const controller = new AbortController();
    const fetch: ModelConnectionFetch = async (_url, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      return Response.json(message([textBlock]));
    };
    const error = await refusal(bind(host, fetch).generate(MODEL)(context(controller.signal)));

    expect(error.reason).toBe('cancelled');
    expect(host.failures).toEqual([]);
  });

  it('refuses a redirect without following it', async () => {
    const { sent, fetch } = recording(
      () => new Response(null, { status: 307, headers: { location: 'https://other.example/v1' } }),
    );
    const error = await refusal(bind(hostFor(), fetch).generate(MODEL)(context()));

    expect(error.reason).toBe('redirect-refused');
    expect(sent).toHaveLength(1);
  });
});

describe('a refusal sends nothing', () => {
  it.each([
    ['plan', { auth: 'plan', billing: 'plan' }, 'mode-not-supported'],
    ['workload', { auth: 'workload-identity', billing: 'platform' }, 'mode-not-supported'],
    ['no credential', { auth: 'none', billing: 'none' }, 'mode-not-supported'],
    ['mixed billing', { billing: 'platform' }, 'billing-not-supported'],
    ['a harness', { purpose: 'agent-harness' }, 'purpose-not-supported'],
  ] as const)('for %s, in any deployment', (_name, overrides, reason) => {
    for (const runtime of ['local', 'hosted', 'customer-managed'] as const) {
      const { sent, fetch } = recording();
      const host = hostFor({ ...overrides, runtime });
      expect(() => bind(host, fetch)).toThrow(reason);
      expect(sent).toHaveLength(0);
      expect(host.reads).toEqual([]);
    }
  });

  it.each(['sk-ant-oat01-plan-token', 'sk-ant-ort01-refresh', 'ya29.generic-oauth-token'])(
    'for the token %s stored as an API key',
    async (token) => {
      const { sent, fetch } = recording();
      const error = await refusal(bind(hostFor({}, token), fetch).generate(MODEL)(context()));

      expect(error.reason).toBe('credential-refused');
      expect(sent).toHaveLength(0);
      expect(exposed(error)).not.toContain(token);
    },
  );

  it.each([
    ['revoked', (host: ExampleConnectionHost) => host.revoke(), 'not-a-member'],
    ['expired', (host: ExampleConnectionHost) => host.expire(), 'credential-unavailable'],
  ] as const)('for a %s credential', async (_name, change, reason) => {
    const host = hostFor();
    const { sent, fetch } = recording();
    const generate = bind(host, fetch).generate(MODEL);
    change(host);

    const error = await refusal(generate(context()));
    expect(error.reason).toBe(reason);
    expect(sent).toHaveLength(0);
  });

  it('when the credential is revoked between selection and send', async () => {
    const host = hostFor();
    const { sent, fetch } = recording();
    const generate = bind(host, fetch).generate(MODEL);
    const real = context();
    const toAnthropicTools = real.toolbox.toAnthropicTools.bind(real.toolbox);
    // The dispatch has already been admitted when the provider builds the request.
    real.toolbox.toAnthropicTools = async () => {
      host.revoke();
      return toAnthropicTools();
    };

    const error = await refusal(generate(real));
    expect(error.reason).toBe('not-a-member');
    expect(sent).toHaveLength(0);
  });
});

describe('two accounts on one model', () => {
  it('never share a key, across bindings or a rebind', async () => {
    const first = hostFor();
    const second = hostFor({}, OTHER_KEY);
    const { sent, fetch } = recording();
    const generate = bind(first, fetch).generate(MODEL);
    await generate(context());
    await bind(second, fetch).generate(MODEL)(context());
    first.rebind(OTHER_KEY);
    // The older binding holds the older revision, so it sends nothing for the new account.
    const stale = await refusal(generate(context()));
    expect(stale.reason).toBe('stale-revision');
    await bind(first, fetch).generate(MODEL)(context());

    expect(sent.map((request) => request.headers['x-api-key'])).toEqual([
      KEY,
      OTHER_KEY,
      OTHER_KEY,
    ]);
  });
});

describe('the conformance suite', () => {
  const frames = {
    start: `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: message([]) })}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n`,
    text: (text: string) =>
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`,
    end: 'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
    error: (status: number) =>
      `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: status === 429 ? 'rate_limit_error' : status === 401 ? 'authentication_error' : 'overloaded_error', message: 'failed' } })}\n\n`,
  };

  // The suite's credentials are its own canaries, so they are presented as Developer API keys.
  const prefix = 'sk-ant-api03-';

  const adapter = createConnectionAdapter(async (wire, adapterContext, prompt, onText) => {
    let end: WireEnd | undefined;
    const connection = createAnthropicConnection({
      admission: {
        admit: async (descriptor, request) => {
          const admitted = await adapterContext.admission.admit(descriptor, request);
          if (!admitted.ok) return admitted;
          const secret = admitted.handle.reveal() ?? '';
          return { ok: true, handle: { reveal: () => `${prefix}${secret}` } };
        },
        dispatch: (descriptor, request, run) =>
          adapterContext.admission.dispatch(descriptor, request, run),
      },
      connection: adapterContext.connection,
      request: adapterContext.request,
      fetch: (_url, init) =>
        answerFromWire(
          wire,
          {
            credential: new Headers(init?.headers).get('x-api-key')!.slice(prefix.length),
            billing: 'api-key',
            input: prompt,
            signal: init!.signal!,
          },
          frames,
          (served) => (end = served),
        ),
    });
    await connection.stream(MODEL)({
      ...context(adapterContext.signal),
      streaming: {
        messageId: 'conformance',
        update: () => {},
        reportPart: (event) => {
          if (event.type === 'delta' && event.delta.kind === 'text') onText(event.delta.text);
        },
      },
    });
    return end;
  });

  it('passes every case it declares', async () => {
    const report = await runProviderConformance(adapter);
    expect(report.failed).toEqual([]);
    expect(
      report.decisions.filter((decision) => decision.status === 'pass').length,
    ).toBeGreaterThan(5);
  });
});
