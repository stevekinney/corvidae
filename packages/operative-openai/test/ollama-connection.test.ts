/**
 * The Ollama connection (COR-3281), against two local servers: the configured one and another that
 * must never be called.
 */
import { createToolbox } from 'armorer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Conversation } from 'conversationalist';

import { createMemoryDiscoveryCache, createModelDiscovery } from '@lostgradient/model-connections';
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
  readBackendDescriptors,
  type GenerateContext,
  type ModelConnectionFetch,
  type StreamingHandle,
} from '@lostgradient/operative/provider-kit';

import { createOllamaConnection } from '../src/ollama-connection.ts';
import { isOpenAIOutputLimitError } from '../src/openai-errors.ts';

const MODEL = { model: 'llama3.2' };
const PROMPT = 'canary-prompt';
const ANSWER = 'canary-answer';

const AMBIENT = {
  OPENAI_API_KEY: 'sk-ambient',
  OPENAI_ADMIN_KEY: 'sk-admin-ambient',
  OPENAI_BASE_URL: 'https://ambient.example',
  OPENAI_ORG_ID: 'org-ambient',
  OPENAI_PROJECT_ID: 'proj-ambient',
  OPENAI_CUSTOM_HEADERS:
    'authorization: Bearer ambient\naccept: text/ambient\nAccept: text/ambient-two\ncontent-type: text/ambient',
  OLLAMA_HOST: 'https://ambient.example',
  OLLAMA_API_KEY: 'ambient',
};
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
  restoreEnvironment = setEnvironment(AMBIENT);
});
afterEach(() => restoreEnvironment());

interface Seen {
  method: string;
  path: string;
  authorization: string | null;
}

function server(handle: (path: string, request: Request) => Response) {
  const seen: Seen[] = [];
  const instance = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const path = new URL(request.url).pathname;
      seen.push({
        method: request.method,
        path,
        authorization: request.headers.get('authorization'),
      });
      return handle(path, request);
    },
  });
  return { seen, url: `http://127.0.0.1:${instance.port}`, stop: () => instance.stop(true) };
}

const completion = {
  id: 'c',
  choices: [{ index: 0, message: { role: 'assistant', content: ANSWER }, finish_reason: 'stop' }],
};
const tags = [
  { name: 'llama3.2:latest' },
  { name: 'gpt-4.1:latest' },
  { name: 'forwarded:latest', remote_model: 'big', remote_host: 'https://ollama.com:443' },
  { name: 'gpt-oss:120b-cloud' },
];

let respond: (path: string, request: Request) => Response;
let configured: ReturnType<typeof server>;
let other: ReturnType<typeof server>;
beforeAll(() => {
  configured = server((path, request) => respond(path, request));
  other = server(() => Response.json(completion));
});
afterAll(async () => {
  await configured.stop();
  await other.stop();
});
beforeEach(() => {
  configured.seen.length = 0;
  other.seen.length = 0;
  respond = (path) => Response.json(path === '/api/tags' ? { models: tags } : completion);
});

const LOCAL = {
  runtime: 'local',
  auth: 'none',
  billing: 'none',
  reference: undefined,
} as const;

function context(signal?: AbortSignal): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage(PROMPT);
  return {
    conversation,
    step: 0,
    toolbox: createToolbox([]),
    ...(signal === undefined ? {} : { signal }),
  };
}

function bind(
  host: ExampleConnectionHost = createExampleConnectionHost(LOCAL),
  endpoint = configured.url,
  send: ModelConnectionFetch = fetch,
) {
  return createOllamaConnection({
    admission: host.admission,
    connection: host.connection(),
    request: host.request(),
    fetch: send,
    endpoint,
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

describe('the configured server', () => {
  it('generates with no credential and no price', async () => {
    const generate = bind().generate({ model: 'gpt-4.1' });
    const response = await generate(context());

    expect(response.content).toBe(ANSWER);
    expect(response.usage).toBeUndefined();
    expect(readBackendDescriptors(generate) ?? []).toEqual([]);
    expect(configured.seen).toEqual([
      { method: 'GET', path: '/api/tags', authorization: null },
      { method: 'POST', path: '/v1/chat/completions', authorization: null },
    ]);
  });

  it('takes no header from the environment', async () => {
    const sent: Record<string, string>[] = [];
    const send: ModelConnectionFetch = (url, init) => {
      sent.push(Object.fromEntries(new Headers(init?.headers)));
      return fetch(url, init);
    };
    await bind(createExampleConnectionHost(LOCAL), configured.url, send).generate(MODEL)(context());

    expect(sent.at(-1)).toEqual({ accept: 'application/json', 'content-type': 'application/json' });
  });

  it('lists the models it runs itself, with unknown quota', async () => {
    const host = createExampleConnectionHost(LOCAL);
    const discovery = createModelDiscovery({
      authority: {
        lookup: async () => ({
          memberOfWorkspace: true,
          grantedOrganizations: [],
          connection: host.connection(),
          accountId: 'local',
          signedIn: true,
          epoch: '1',
          deploymentAvailable: true,
        }),
      },
      provider: bind(host).discoveryProvider(),
      cache: createMemoryDiscoveryCache(),
      clock: { now: () => 1 },
      freshForMilliseconds: 1,
      quotaStaleAfterMilliseconds: 1,
    });
    const { principal, workspace, operation, deployment } = host.request();
    const result = await discovery.read(host.connection(), {
      principal,
      workspace,
      operation,
      deployment,
    });

    expect(result.ok && result.catalog.models.map((model) => model.id)).toEqual([
      'llama3.2:latest',
      'gpt-4.1:latest',
    ]);
    expect(result.ok && result.catalog.quota.state).toBe('unknown');
  });

  it.each([
    ['a missing model', 'mistral', 'model-not-installed', 1],
    ['a forwarded model', 'forwarded', 'remote-model-refused', 1],
    ['a cloud model', 'gpt-oss:120b-cloud', 'remote-model-refused', 0],
    ['a cloud model named in capitals', 'gpt-oss:120b-CLOUD', 'remote-model-refused', 0],
  ])('refuses %s without a pull or a prompt', async (_name, model, reason, requests) => {
    const host = createExampleConnectionHost(LOCAL);
    const error = await refusal(bind(host).generate({ model })(context()));

    expect(error.reason).toBe(reason);
    expect(configured.seen.map((request) => request.path)).toEqual(
      Array.from({ length: requests }, () => '/api/tags'),
    );
    expect(host.failures).toEqual([]);
  });
});

describe('an answer cut off at the output limit', () => {
  it.each(['generate', 'stream'] as const)(
    'is the model ending on a %s call, not an uncertain completion',
    async (kind) => {
      const frame = { id: 'c', object: 'chat.completion.chunk' };
      respond = (path) => {
        if (path === '/api/tags') return Response.json({ models: tags });
        if (kind === 'generate') {
          return Response.json({
            ...completion,
            choices: [{ ...completion.choices[0], finish_reason: 'length' }],
          });
        }
        const chunks = [
          { ...frame, choices: [{ index: 0, delta: { content: ANSWER } }] },
          { ...frame, choices: [{ index: 0, delta: {}, finish_reason: 'length' }] },
        ];
        return new Response(
          `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      };
      const host = createExampleConnectionHost(LOCAL);
      const connection = bind(host);
      const call =
        kind === 'generate'
          ? connection.generate(MODEL)(context())
          : connection.stream(MODEL)({
              ...context(),
              streaming: { update: () => {}, messageId: 'message-1' },
            });
      const error: unknown = await call.catch((thrown: unknown) => thrown);

      expect(isOpenAIOutputLimitError(error)).toBe(true);
      const limit = error as Error;
      expect(JSON.stringify([limit.message, Object.entries(limit), limit.cause])).not.toContain(
        ANSWER,
      );
      expect(host.failures).toEqual([]);
    },
  );
});

describe('the console', () => {
  it('gets no prompt or answer with SDK logging asked for', async () => {
    Bun.env['OPENAI_LOG'] = 'debug';
    const spies = (['debug', 'log', 'info', 'warn', 'error', 'trace'] as const).map((method) =>
      spyOn(console, method).mockImplementation(() => {}),
    );
    await bind().generate(MODEL)(context());
    const written = Bun.inspect(spies.flatMap((spy) => spy.mock.calls));
    for (const spy of spies) spy.mockRestore();
    delete Bun.env['OPENAI_LOG'];

    for (const secret of [PROMPT, ANSWER]) expect(written).not.toContain(secret);
  });
});

describe('another destination', () => {
  it.each(['/api/tags', '/v1/chat/completions'])('is not followed from %s', async (redirected) => {
    respond = (path) =>
      path === redirected
        ? new Response(null, { status: 307, headers: { location: `${other.url}${path}` } })
        : Response.json(path === '/api/tags' ? { models: tags } : completion);
    const error = await refusal(bind().generate(MODEL)(context()));

    expect(error.reason).toBe('redirect-refused');
    expect(other.seen).toEqual([]);
  });

  it('cannot be named by a model call', () => {
    // A caller that escaped the types still cannot name one.
    const elsewhere: object = { ...MODEL, baseURL: other.url };
    const injected: object = { ...MODEL, client: {} };
    expect(() => bind().generate(elsewhere as typeof MODEL)).toThrow('baseURL');
    expect(() => bind().generate(injected as typeof MODEL)).toThrow('client');
  });

  it.each(['file:///tmp/ollama', 'http://user:pass@127.0.0.1:11434', 'localhost:11434'])(
    'cannot be configured as %s',
    (endpoint) => {
      expect(() => bind(undefined, endpoint)).toThrow(TypeError);
    },
  );

  it.each([
    ['a hosted runtime', { ...LOCAL, runtime: 'hosted' }, 'runtime-not-supported'],
    ['an API key', {}, 'mode-not-supported'],
  ] as const)('is refused for %s', (_name, overrides, reason) => {
    expect(() => bind(createExampleConnectionHost(overrides))).toThrow(reason);
  });

  it('is not tried when the runtime is unavailable', async () => {
    const stopped = server(() => Response.json({}));
    await stopped.stop();
    const host = createExampleConnectionHost(LOCAL);
    const error = await refusal(bind(host, stopped.url).generate(MODEL)(context()));

    expect(error.reason).toBe('runtime-unavailable');
    expect(other.seen).toEqual([]);
  });

  it('sends nothing once the principal is revoked', async () => {
    const host = createExampleConnectionHost(LOCAL);
    const generate = bind(host).generate(MODEL);
    host.revoke();

    const error = await refusal(generate(context()));
    expect(error.reason).toBe('not-a-member');
    expect(configured.seen).toEqual([]);
  });
});

describe('stop during a stream', () => {
  it('gives one canceled result and closes the request', async () => {
    const chunk = `data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { content: 'a' }, finish_reason: null }] })}\n\n`;
    const closed = Promise.withResolvers<void>();
    respond = (path) =>
      path === '/api/tags'
        ? Response.json({ models: tags })
        : new Response(
            new ReadableStream({
              start: (stream) => stream.enqueue(new TextEncoder().encode(chunk)),
              cancel: () => closed.resolve(),
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
    const host = createExampleConnectionHost(LOCAL);
    const controller = new AbortController();
    const streaming: StreamingHandle = {
      messageId: 'message-1',
      update: () => controller.abort(),
    };
    const error = await refusal(
      bind(host).stream(MODEL)({ ...context(controller.signal), streaming }),
    );

    expect(error.reason).toBe('cancelled');
    expect(host.failures).toEqual([]);
    await closed.promise;
  });
});

describe('the conformance suite', () => {
  const chunk = (delta: object, finishReason: string | null = null) =>
    `data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
  const frames = {
    start: '',
    text: (text: string) => chunk({ content: text }),
    end: `${chunk({}, 'stop')}data: [DONE]\n\n`,
    // A stand-in in the OpenAI error shape, carrying a `type` and no status. Ollama's documentation
    // does not describe a failure inside a stream.
    error: (status: number) =>
      `data: ${JSON.stringify({ error: { type: status >= 500 ? 'api_error' : 'invalid_request_error', message: 'failed' } })}\n\n`,
  };

  const adapter = createConnectionAdapter(
    async (wire, adapterContext, prompt, onText) => {
      let end: WireEnd | undefined;
      const connection = createOllamaConnection({
        admission: adapterContext.admission,
        connection: adapterContext.connection,
        request: adapterContext.request,
        endpoint: 'http://127.0.0.1:11434',
        fetch: (url, init) =>
          url.endsWith('/api/tags')
            ? Promise.resolve(Response.json({ models: tags }))
            : answerFromWire(
                wire,
                { credential: undefined, billing: 'none', input: prompt, signal: init!.signal! },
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
    },
    undefined,
    'local',
  );

  it('passes every case it declares', async () => {
    const report = await runProviderConformance(adapter);
    expect(report.failed).toEqual([]);
    const passed = report.decisions
      .filter((decision) => decision.status === 'pass')
      .map((decision) => decision.caseId);
    expect(passed).toContain('inference/local/failure-once');
  });
});
