/**
 * COR-3126 AC5, AC6, AC7 and AC9: each plan failure is typed by what the endpoint said, a usage
 * limit costs exactly one request on the plan's token, a token function that fails sends nothing,
 * and no token value reaches an error, a log line or the console.
 */
import { createToolbox } from 'armorer';
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Conversation } from 'conversationalist';

import type { GenerateContext } from '@lostgradient/operative/provider-kit';
import { ProviderError, shouldRetryProviderError } from '@lostgradient/operative/provider-kit';

import type { OpenAIPlanError, OpenAIPlanErrorKind } from '../src/openai-plan.ts';
import { isOpenAIPlanError, listOpenAIPlanModels } from '../src/openai-plan.ts';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
} from '../src/openai-responses.ts';
import { createResponsesFake, failureResponse, type ResponsesAnswer } from './responses-fake.ts';

type Mode = 'whole' | 'streamed';
const MODES: readonly Mode[] = ['whole', 'streamed'];

/** A value no real token could be: if it shows up anywhere, a token was printed. */
const TOKEN = 'tok-SECRET-9f3a7c1e';

function context(): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hi');
  return { conversation, step: 0, toolbox: createToolbox([]) };
}

function planProvider(mode: Mode, options: Record<string, unknown>) {
  const settings = { model: 'gpt-5', token: () => TOKEN, ...options } as never;
  return mode === 'whole'
    ? createOpenAIResponsesProvider(settings)
    : createOpenAIResponsesProviderStream(settings);
}

async function callProvider(mode: Mode, options: Record<string, unknown>) {
  const provider = planProvider(mode, options);
  return mode === 'whole'
    ? await (provider as (context: GenerateContext) => Promise<unknown>)(context())
    : await (provider as (context: GenerateContext & { streaming: unknown }) => Promise<unknown>)({
        ...context(),
        streaming: { messageId: 'm', update: () => {} },
      });
}

/** Every string the error and its cause chain expose: message, stack, and every own field. */
function serialize(error: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  let current: unknown = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const record = current as Record<string, unknown>;
    parts.push(String(record['message']), String(record['stack']));
    for (const name of Object.getOwnPropertyNames(current)) {
      try {
        parts.push(`${name}=${JSON.stringify(record[name])}`);
      } catch {
        parts.push(`${name}=${String(record[name])}`);
      }
    }
    current = record['cause'];
  }
  return parts.join('\n');
}

let consoleOutput: string[] = [];
const spies: Array<{ mockRestore(): void }> = [];

beforeEach(() => {
  consoleOutput = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spies.push(
      spyOn(console, method).mockImplementation((...parameters: unknown[]) => {
        consoleOutput.push(parameters.map(String).join(' '));
      }),
    );
  }
});

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** The error a call fails with, after checking no token value is in it or on the console (AC9). */
async function failure(call: () => Promise<unknown>): Promise<Record<string, unknown>> {
  let error: unknown;
  try {
    await call();
  } catch (caught) {
    error = caught;
  }
  if (error === undefined) throw new Error('expected the call to fail');
  expect(serialize(error)).not.toContain(TOKEN);
  expect(consoleOutput.join('\n')).not.toContain(TOKEN);
  return error as Record<string, unknown>;
}

interface Row {
  readonly kind: OpenAIPlanErrorKind;
  readonly status: number;
  readonly code?: string;
  readonly retryable: boolean;
}

const HTTP_ROWS: readonly Row[] = [
  { kind: 'unauthorized', status: 401, retryable: false },
  { kind: 'forbidden', status: 403, retryable: false },
  { kind: 'unavailable', status: 503, retryable: true },
  {
    kind: 'not-eligible',
    status: 403,
    code: 'subscription_sharing_user_not_eligible',
    retryable: false,
  },
  {
    kind: 'usage-limit',
    status: 429,
    code: 'subscription_sharing_usage_limit_exceeded',
    retryable: false,
  },
  {
    kind: 'usage-unavailable',
    status: 503,
    code: 'subscription_sharing_usage_unavailable',
    retryable: true,
  },
  {
    kind: 'unsupported-capability',
    status: 400,
    code: 'subscription_sharing_unsupported_capability',
    retryable: false,
  },
  {
    kind: 'route-not-supported',
    status: 403,
    code: 'subscription_sharing_route_not_supported',
    retryable: false,
  },
  {
    kind: 'invalid-user',
    status: 401,
    code: 'subscription_sharing_invalid_user',
    retryable: false,
  },
  {
    kind: 'user-unavailable',
    status: 503,
    code: 'subscription_sharing_user_unavailable',
    retryable: true,
  },
  {
    kind: 'scope-not-authorized',
    status: 403,
    code: 'chatpass_v2_scope_not_authorized',
    retryable: false,
  },
  {
    kind: 'invalid-authorization-context',
    status: 403,
    code: 'chatpass_v2_invalid_authorization_context',
    retryable: false,
  },
];

function bodyFor(row: Row): unknown {
  // The endpoint's body is `{ error: { code, message, param } }`, or `{ detail }` before a stream.
  if (row.code === undefined) {
    return row.status === 503 ? { detail: 'Routing unavailable.' } : { error: { message: 'No.' } };
  }
  return {
    error: {
      code: row.code,
      message: 'The plan said no.',
      param: row.kind === 'unsupported-capability' ? 'temperature' : null,
    },
  };
}

describe('a failure before a stream opens (AC5)', () => {
  for (const mode of MODES) {
    for (const row of HTTP_ROWS) {
      it(`is ${row.kind} for ${row.status}${row.code === undefined ? ' with no code' : ` ${row.code}`}, ${mode}`, async () => {
        const fake = createResponsesFake([
          () => failureResponse(row.status, bodyFor(row), { 'x-request-id': 'req_abc' }),
        ]);

        const error = await failure(() => callProvider(mode, { client: fake.sdk() }));

        expect(isOpenAIPlanError(error)).toBe(true);
        expect(error).toBeInstanceOf(ProviderError);
        expect(error).toMatchObject({
          kind: row.kind,
          code: row.code,
          statusCode: row.status,
          requestId: 'req_abc',
          retryable: row.retryable,
          provider: 'openai',
        });
        expect((error as unknown as OpenAIPlanError).param).toBe(
          row.kind === 'unsupported-capability' ? 'temperature' : undefined,
        );
        expect(shouldRetryProviderError(error)).toBe(row.retryable);
      });
    }

    it(`leaves a failure it has no row for as a plain ProviderError, ${mode}`, async () => {
      const fake = createResponsesFake([
        () => failureResponse(500, { error: { code: 'server_error', message: 'On fire.' } }),
      ]);
      const error = await failure(() => callProvider(mode, { client: fake.sdk() }));
      expect(error).toBeInstanceOf(ProviderError);
      expect(isOpenAIPlanError(error)).toBe(false);
      expect(error).toMatchObject({ statusCode: 500 });
    });

    it(`leaves a 429 with another code as a plain ProviderError, ${mode}`, async () => {
      const fake = createResponsesFake([
        () => failureResponse(429, { error: { code: 'rate_limit_exceeded', message: 'Slow.' } }),
      ]);
      const error = await failure(() => callProvider(mode, { client: fake.sdk() }));
      expect(isOpenAIPlanError(error)).toBe(false);
      expect(error).toMatchObject({ statusCode: 429 });
    });
  }
});

describe('a failure inside a stream (AC5)', () => {
  const IN_STREAM: ReadonlyArray<readonly [OpenAIPlanErrorKind, string, boolean]> = [
    ['usage-limit', 'subscription_sharing_usage_limit_exceeded', false],
    ['usage-unavailable', 'subscription_sharing_usage_unavailable', true],
  ];
  for (const mode of MODES) {
    for (const [kind, code, retryable] of IN_STREAM) {
      it(`is ${kind} for a response.failed with ${code}, keeping the response id and usage, ${mode}`, async () => {
        const fake = createResponsesFake([
          {
            status: 'failed',
            failure: { code, message: 'The plan said no.' },
            usage: { prompt: 4, completion: 2, total: 6 },
          },
        ]);

        const error = await failure(() => callProvider(mode, { client: fake.sdk() }));

        expect(isOpenAIPlanError(error)).toBe(true);
        expect(error).toMatchObject({
          kind,
          code,
          retryable,
          responseId: 'resp_test',
          usage: { prompt: 4, completion: 2, total: 6 },
        });
        expect(error['statusCode']).toBeUndefined();
        expect(shouldRetryProviderError(error)).toBe(retryable);
      });
    }

    it(`keeps any other in-stream failure as the provider-error stop, ${mode}`, async () => {
      const fake = createResponsesFake([
        { status: 'failed', failure: { code: 'server_error', message: 'Broke.' } },
      ]);
      const error = await failure(() => callProvider(mode, { client: fake.sdk() }));
      expect(isOpenAIPlanError(error)).toBe(false);
      expect(error).toMatchObject({ stop: 'provider-error', rawStop: 'server_error' });
    });
  }
});

describe('the model list (AC5)', () => {
  it('is unauthorized for a 401', async () => {
    const fake = createResponsesFake([
      () =>
        failureResponse(401, { error: { message: 'Bad token.' } }, { 'x-request-id': 'req_list' }),
    ]);

    const error = await failure(() => listOpenAIPlanModels({ token: TOKEN, fetch: fake.fetch }));

    expect(error).toMatchObject({
      kind: 'unauthorized',
      statusCode: 401,
      requestId: 'req_list',
      retryable: false,
    });
  });

  it('is typed by its code too, and a failure it has no row for is a plain ProviderError', async () => {
    const fake = createResponsesFake([
      () =>
        failureResponse(429, {
          error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Used up.' },
        }),
      () => failureResponse(500, { error: { message: 'On fire.' } }),
    ]);
    const limited = await failure(() => listOpenAIPlanModels({ token: TOKEN, fetch: fake.fetch }));
    const broken = await failure(() => listOpenAIPlanModels({ token: TOKEN, fetch: fake.fetch }));
    expect(limited).toMatchObject({ kind: 'usage-limit', retryable: false });
    expect(isOpenAIPlanError(broken)).toBe(false);
    expect(broken).toMatchObject({ statusCode: 500 });
  });

  it('sends no request for a token that is not usable', async () => {
    const fake = createResponsesFake([]);
    const error = await failure(() => listOpenAIPlanModels({ token: '', fetch: fake.fetch }));
    expect(error).toMatchObject({ kind: 'token-unavailable', retryable: false });
    expect(fake.requests).toHaveLength(0);
  });
});

describe('a usage limit never falls back to another billing path (AC6)', () => {
  const originalKey = process.env['OPENAI_API_KEY'];
  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'sk-env-key-must-never-be-sent';
  });
  afterEach(() => {
    if (originalKey === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = originalKey;
  });

  const USAGE_LIMIT = 'subscription_sharing_usage_limit_exceeded';
  const answers: ReadonlyArray<readonly [string, () => ResponsesAnswer]> = [
    [
      'a 429 before the stream',
      () => () => failureResponse(429, { error: { code: USAGE_LIMIT, message: 'Used up.' } }),
    ],
    [
      'a response.failed inside the stream',
      () => ({ status: 'failed', failure: { code: USAGE_LIMIT, message: 'Used up.' } }),
    ],
  ];

  for (const mode of MODES) {
    for (const [name, answer] of answers) {
      it(`sends exactly one request, on the plan's token, to an injected client after ${name}, ${mode}`, async () => {
        // A second answer is queued: a fallback or a retry would be served it.
        const fake = createResponsesFake([answer(), { text: 'billed elsewhere' }], { plan: true });

        const error = await failure(() => callProvider(mode, { client: fake.sdk() }));

        expect(error).toMatchObject({ kind: 'usage-limit' });
        expect(fake.requests).toHaveLength(1);
        expect(fake.requests[0]!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      });
    }
  }

  /** A local server that answers every request with the usage limit, and records each one. */
  function serveUsageLimit(inStream: boolean) {
    const received: Array<{ authorization: string | null; path: string }> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        received.push({
          authorization: request.headers.get('authorization'),
          path: new URL(request.url).pathname,
        });
        if (!inStream) {
          return Response.json(
            { error: { code: USAGE_LIMIT, message: 'Used up.' } },
            { status: 429 },
          );
        }
        const failed = {
          type: 'response.failed',
          response: {
            id: 'resp_local',
            status: 'failed',
            error: { code: USAGE_LIMIT, message: 'Used up.' },
            output: [],
          },
        };
        return new Response(`event: response.failed\ndata: ${JSON.stringify(failed)}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    return { server, received };
  }

  for (const mode of MODES) {
    for (const inStream of [false, true]) {
      it(`sends exactly one request, on the plan's token, from a client the provider builds, ${inStream ? 'in-stream' : 'a 429'}, ${mode}`, async () => {
        const { server, received } = serveUsageLimit(inStream);
        try {
          const error = await failure(() =>
            callProvider(mode, { baseURL: `http://127.0.0.1:${server.port}/v1` }),
          );

          expect(error).toMatchObject({ kind: 'usage-limit' });
          expect(received).toEqual([{ authorization: `Bearer ${TOKEN}`, path: '/v1/responses' }]);
        } finally {
          await server.stop(true);
        }
      });
    }
  }
});

describe('the provider never resends a plan failure (AC6)', () => {
  const RETRYABLE_ROWS: ReadonlyArray<readonly [OpenAIPlanErrorKind, number, string]> = [
    ['usage-limit', 429, 'subscription_sharing_usage_limit_exceeded'],
    ['usage-unavailable', 503, 'subscription_sharing_usage_unavailable'],
  ];
  for (const mode of MODES) {
    for (const [kind, status, code] of RETRYABLE_ROWS) {
      it(`sends a ${status} once from an injected client left at the SDK's default retries, ${mode}`, async () => {
        const fake = createResponsesFake(
          Array.from(
            { length: 4 },
            () => () => failureResponse(status, { error: { code, message: 'No.' } }),
          ),
          { plan: true },
        );
        // The SDK's own default is two retries: the request options must switch them off.
        const { OpenAI } = await import('openai');
        const client = new OpenAI({
          apiKey: 'sk-test',
          fetch: fake.fetch as unknown as typeof fetch,
        });

        const error = await failure(() => callProvider(mode, { client }));

        expect(error).toMatchObject({ kind, code, statusCode: status });
        expect(fake.requests).toHaveLength(1);
      });
    }
  }
});

describe('a token function that fails (AC7)', () => {
  const cases: ReadonlyArray<readonly [string, () => unknown, boolean]> = [
    [
      'throws',
      () => {
        throw new Error('sign in again');
      },
      true,
    ],
    ['rejects', () => Promise.reject(new Error('sign in again')), true],
    ['returns an empty string', () => '', false],
    ['returns a blank string', () => '   ', false],
    ['returns nothing', () => undefined, false],
    ['returns an object', () => ({ accessToken: TOKEN }), false],
    ['returns a number', () => 42, false],
  ];
  for (const mode of MODES) {
    for (const [name, token, hasCause] of cases) {
      it(`fails token-unavailable and sends no request when it ${name}, ${mode}`, async () => {
        const fake = createResponsesFake([{ text: 'never served' }]);

        const error = await failure(() => callProvider(mode, { client: fake.sdk(), token }));

        expect(isOpenAIPlanError(error)).toBe(true);
        expect(error).toMatchObject({ kind: 'token-unavailable', retryable: false });
        expect(shouldRetryProviderError(error)).toBe(false);
        expect(fake.requests).toHaveLength(0);
        if (hasCause) expect((error['cause'] as Error).message).toBe('sign in again');
        else expect(error['cause']).toBeUndefined();
      });
    }
  }

  it('keeps the thrown error as the cause itself', async () => {
    const thrown = new Error('sign in again');
    const fake = createResponsesFake([]);
    const error = await failure(() =>
      callProvider('whole', {
        client: fake.sdk(),
        token: () => {
          throw thrown;
        },
      }),
    );
    expect(error['cause']).toBe(thrown);
  });
});
