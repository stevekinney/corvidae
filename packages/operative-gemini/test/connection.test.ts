/**
 * The Gemini connection (COR-3271). The real SDK runs; only the host's `fetch` is fake, and the
 * global `fetch` throws, so every request asserted here is all that would have left the process.
 */
import { createToolbox } from 'armorer';
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Conversation } from 'conversationalist';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createMemoryDiscoveryCache,
  createModelDiscovery,
  type ResolutionRequest,
} from '@lostgradient/model-connections';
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
  type GenerateContext,
  type ModelConnectionFetch,
  type StreamingHandle,
} from '@lostgradient/operative/provider-kit';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { createGeminiConnection, type GeminiWorkloadTarget } from '../src/connection.ts';

const KEY = 'AIza-canary-key-one';
const OTHER_KEY = 'AIza-canary-key-two';
const TOKEN = 'workload-canary-token';
const PROMPT = 'canary-prompt';
const ANSWER = 'canary-answer';
const MODEL = { model: 'gemini-2.5-flash' };
const TARGET: GeminiWorkloadTarget = { project: 'authorized-project', location: 'us-central1' };

const AMBIENT = {
  GOOGLE_API_KEY: 'AIza-ambient',
  GEMINI_API_KEY: 'AIza-ambient-two',
  GOOGLE_CLOUD_PROJECT: 'ambient-project',
  GOOGLE_CLOUD_LOCATION: 'ambient-location',
  GOOGLE_GENAI_USE_VERTEXAI: 'true',
  GOOGLE_GENAI_USE_ENTERPRISE: 'true',
  GOOGLE_GEMINI_BASE_URL: 'https://ambient.example',
  GOOGLE_VERTEX_BASE_URL: 'https://ambient.example',
};
// A home folder holding application default credentials, as a signed-in `gcloud` leaves them.
const home = mkdtempSync(join(tmpdir(), 'gemini-home-'));
const applicationDefault = join(home, '.config/gcloud/application_default_credentials.json');
mkdirSync(join(applicationDefault, '..'), { recursive: true });
writeFileSync(
  applicationDefault,
  JSON.stringify({
    type: 'authorized_user',
    client_id: 'home-canary',
    client_secret: 'home-canary',
    refresh_token: 'home-canary',
  }),
);
afterAll(() => rmSync(home, { recursive: true, force: true }));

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
let ambientFetch: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>;
beforeEach(() => {
  restoreEnvironment = setEnvironment({
    ...AMBIENT,
    HOME: home,
    CLOUDSDK_CONFIG: join(home, '.config/gcloud'),
    GOOGLE_APPLICATION_CREDENTIALS: applicationDefault,
  });
  ambientFetch = spyOn(globalThis, 'fetch').mockImplementation((() => {
    throw new Error('the SDK used the ambient fetch');
  }) as unknown as typeof fetch);
});
afterEach(() => {
  expect(ambientFetch).not.toHaveBeenCalled();
  ambientFetch.mockRestore();
  restoreEnvironment();
});

function context(signal?: AbortSignal): GenerateContext {
  const conversation = new Conversation();
  conversation.appendSystemMessage('Answer briefly.');
  conversation.appendUserMessage(PROMPT);
  return {
    conversation,
    step: 0,
    toolbox: createToolbox([]),
    ...(signal === undefined ? {} : { signal }),
  };
}

const streaming = (updates: string[] = []): StreamingHandle => ({
  update: (text) => updates.push(text),
  messageId: 'message-1',
});

const answer = (text = ANSWER, usage = true) => ({
  candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
  ...(usage
    ? { usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 5, totalTokenCount: 8 } }
    : {}),
});

const sse = (...chunks: unknown[]) =>
  new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

function recording(respond: (url: string) => Response = () => Response.json(answer())) {
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetch: ModelConnectionFetch = async (url, init) => {
    sent.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    return respond(url);
  };
  return { sent, fetch };
}

type Overrides = Parameters<typeof createExampleConnectionHost>[0];
const WORKLOAD: Overrides = { auth: 'workload-identity', billing: 'platform' };

function bind(
  host: ExampleConnectionHost,
  fetch: ModelConnectionFetch,
  workload?: GeminiWorkloadTarget,
) {
  return createGeminiConnection({
    admission: host.admission,
    connection: host.connection(),
    request: host.request(),
    fetch,
    workload,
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

describe('each route', () => {
  it('sends an API key to the Developer API model and nothing ambient', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { sent, fetch } = recording();
    const response = await bind(host, fetch).generate(MODEL)(context());

    expect(response.content).toBe(ANSWER);
    expect(response.usage).toMatchObject({ prompt: 3, completion: 5, total: 8 });
    expect(sent.map((request) => request.url)).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    ]);
    expect(sent[0]!.headers).toEqual({ 'content-type': 'application/json', 'x-goog-api-key': KEY });
  });

  it('sends a workload token to the authorized project only', async () => {
    const host = createExampleConnectionHost(WORKLOAD, TOKEN);
    const { sent, fetch } = recording();
    await bind(host, fetch, TARGET).generate(MODEL)(context());

    expect(sent.map((request) => request.url)).toEqual([
      'https://us-central1-aiplatform.googleapis.com/v1beta1/projects/authorized-project/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent',
    ]);
    expect(sent[0]!.headers).toEqual({
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
    });
  });

  it.each([
    ['global', 'https://aiplatform.googleapis.com/'],
    ['eu', 'https://aiplatform.eu.rep.googleapis.com/'],
  ])('uses the %s endpoint', async (location, origin) => {
    const host = createExampleConnectionHost(WORKLOAD, TOKEN);
    const { sent, fetch } = recording();
    await bind(host, fetch, { ...TARGET, location }).generate(MODEL)(context());

    expect(sent[0]!.url.startsWith(origin)).toBe(true);
  });

  it('refuses a model name that reaches into another project', async () => {
    const host = createExampleConnectionHost(WORKLOAD, TOKEN);
    const { sent, fetch } = recording();
    const error = await refusal(
      bind(host, fetch, TARGET).generate({
        model: 'projects/other-project/locations/global/publishers/google/models/gemini-2.5-flash',
      })(context()),
    );

    expect(error.reason).toBe('destination-refused');
    expect(sent).toEqual([]);
  });

  it('streams text, and says usage was not stated when it was not', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const updates: string[] = [];
    const { fetch } = recording(() => sse(answer(ANSWER, false)));
    const response = await bind(host, fetch).stream(MODEL)({
      ...context(),
      streaming: streaming(updates),
    });

    expect(updates).toEqual([ANSWER]);
    expect(response.usage).toBeUndefined();
  });

  it('fails a stream that ends without a stop, without its text', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { fetch } = recording(() =>
      sse({ candidates: [{ content: { role: 'model', parts: [{ text: ANSWER }] } }] }),
    );
    const error: unknown = await bind(host, fetch)
      .stream(MODEL)({ ...context(), streaming: streaming() })
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(ANSWER);
  });

  it('returns one canceled result', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const controller = new AbortController();
    const { fetch } = recording(() => {
      controller.abort();
      return Response.json(answer());
    });
    const error = await refusal(bind(host, fetch).generate(MODEL)(context(controller.signal)));

    expect(error.reason).toBe('cancelled');
    expect(host.failures).toEqual([]);
  });

  it('classifies a rejected key without repeating it', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { fetch } = recording(() =>
      Response.json(
        { error: { code: 401, message: `${KEY} ${PROMPT}`, status: 'UNAUTHENTICATED' } },
        { status: 401 },
      ),
    );
    const error = await refusal(bind(host, fetch).generate(MODEL)(context()));

    expect(error.failure).toBe('reauthorize');
    const seen = JSON.stringify([error.message, error.stack, Object.entries(error), host.failures]);
    for (const secret of [KEY, PROMPT]) expect(seen).not.toContain(secret);
  });
});

describe('a refusal sends nothing', () => {
  it.each([
    ['a personal sign-in or subscription', { auth: 'plan', billing: 'plan' }, 'mode-not-supported'],
    ['a signed-in command line', { auth: 'none', billing: 'none' }, 'mode-not-supported'],
    ['a partner grant billed elsewhere', { billing: 'platform' }, 'billing-not-supported'],
    ['a harness', { purpose: 'agent-harness' }, 'purpose-not-supported'],
    ['a workload with no project', WORKLOAD, 'project-not-authorized'],
  ] as const)('for %s', (_name, overrides, reason) => {
    const host = createExampleConnectionHost(overrides, KEY);
    const { sent, fetch } = recording();

    expect(() => bind(host, fetch)).toThrow(reason);
    expect(sent).toEqual([]);
    expect(host.reads).toEqual([]);
  });

  it.each([
    ['a project on an API key', {}, TARGET, 'billing-not-supported'],
    ['a workload billed to a key', { auth: 'workload-identity' }, TARGET, 'billing-not-supported'],
  ] as const)('for mixed billing: %s', (_name, overrides, target, reason) => {
    const { sent, fetch } = recording();

    expect(() => bind(createExampleConnectionHost(overrides, KEY), fetch, target)).toThrow(reason);
    expect(sent).toEqual([]);
  });

  it.each([
    { project: 'x/../other', location: 'us-central1' },
    { project: 'authorized-project', location: 'evil.example#' },
  ])('for the target %o', (target) => {
    const host = createExampleConnectionHost(WORKLOAD, TOKEN);

    expect(() => bind(host, recording().fetch, target)).toThrow(TypeError);
  });

  it.each([
    ['an OAuth token as an API key', {}, 'ya29.oauth-token', undefined],
    ['an API key as a workload token', WORKLOAD, KEY, TARGET],
  ] as const)('for %s', async (_name, overrides, credential, target) => {
    const { sent, fetch } = recording();
    const host = createExampleConnectionHost(overrides, credential);
    const error = await refusal(bind(host, fetch, target).generate(MODEL)(context()));

    expect(error.reason).toBe('credential-refused');
    expect(sent).toEqual([]);
  });

  it('for a mismatched audience', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { sent, fetch } = recording();
    const connection = createGeminiConnection({
      admission: host.admission,
      connection: host.connection(),
      request: { ...host.request(), deployment: 'another-deployment' },
      fetch,
    });
    const error = await refusal(connection.generate(MODEL)(context()));

    expect(error.reason).toBe('audience-mismatch');
    expect(sent).toEqual([]);
  });

  it('when the credential is revoked between selection and send', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { sent, fetch } = recording();
    const generate = bind(host, fetch).generate(MODEL);
    const real = context();
    const toGeminiTools = real.toolbox.toGeminiTools.bind(real.toolbox);
    real.toolbox.toGeminiTools = async () => {
      host.revoke();
      return toGeminiTools();
    };
    const error = await refusal(generate(real));

    expect(error.reason).toBe('not-a-member');
    expect(sent).toEqual([]);
  });

  it.each(['cachedContent', 'cacheClient', 'assembler', 'apiKey', 'client', 'baseURL'])(
    'for a model call that sets %s',
    (option) => {
      const host = createExampleConnectionHost({}, KEY);
      const connection = bind(host, recording().fetch);

      expect(() => connection.generate({ ...MODEL, [option]: 'shared' })).toThrow(option);
    },
  );
});

describe('two accounts on one model', () => {
  it('never share a key or cached content', async () => {
    const { sent, fetch } = recording();
    const first = createExampleConnectionHost({}, KEY);
    await bind(first, fetch).generate(MODEL)(context());
    await bind(createExampleConnectionHost({}, OTHER_KEY), fetch).generate(MODEL)(context());

    expect(sent.map((request) => request.headers['x-goog-api-key'])).toEqual([KEY, OTHER_KEY]);
    for (const request of sent) {
      expect(request.body).toContain(PROMPT);
      expect(request.body).not.toContain('cachedContent');
    }
  });

  it('write no key, token, prompt or answer to the console', async () => {
    const written = captureConsole();
    const { fetch } = recording();
    await bind(createExampleConnectionHost({}, KEY), fetch).generate(MODEL)(context());
    await bind(createExampleConnectionHost(WORKLOAD, TOKEN), fetch, TARGET).generate(MODEL)(
      context(),
    );
    const output = written();

    for (const secret of [KEY, TOKEN, PROMPT, ANSWER, 'AIza-ambient', 'home-canary']) {
      expect(output).not.toContain(secret);
    }
  });
});

describe('listing models', () => {
  function discovery(host: ExampleConnectionHost, fetch: ModelConnectionFetch) {
    return createModelDiscovery({
      authority: {
        lookup: async () => ({
          memberOfWorkspace: true,
          grantedOrganizations: [],
          connection: host.connection(),
          accountId: 'account-1',
          signedIn: true,
          epoch: '1',
          deploymentAvailable: true,
        }),
      },
      provider: bind(host, fetch).discoveryProvider(),
      cache: createMemoryDiscoveryCache(),
      clock: { now: () => 1 },
      freshForMilliseconds: 1,
      quotaStaleAfterMilliseconds: 1,
    });
  }
  const claim = (host: ExampleConnectionHost): ResolutionRequest => {
    const { principal, workspace, operation, deployment } = host.request();
    return { principal, workspace, operation, deployment };
  };

  it('reads every page through the admission', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { sent, fetch } = recording((url) =>
      Response.json(
        url.includes('pageToken')
          ? { models: [{ name: 'models/two' }] }
          : {
              models: [{ name: 'models/one', supportedGenerationMethods: ['generateContent'] }],
              nextPageToken: 'next',
            },
      ),
    );
    const result = await discovery(host, fetch).read(host.connection(), claim(host));

    expect(result.ok && result.catalog.models).toEqual([
      { id: 'one', capabilities: ['generateContent'] },
      { id: 'two', capabilities: [] },
    ]);
    expect(result.ok && result.catalog.quota.state).toBe('unknown');
    expect(sent.map((request) => request.headers['x-goog-api-key'])).toEqual([KEY, KEY]);
  });

  it.each([
    ['an entry with no name', { models: [{ displayName: 'x' }] }],
    ['an entry that is not an object', { models: ['x'] }],
    [
      'methods that are not names',
      { models: [{ name: 'models/one', supportedGenerationMethods: 1 }] },
    ],
    ['no list', { modelz: [] }],
    ['a page that is not JSON', undefined],
  ])('rejects %s', async (_name, body) => {
    const host = createExampleConnectionHost({}, KEY);
    const { fetch } = recording(
      () => new Response(body === undefined ? '{"mod' : JSON.stringify(body)),
    );
    const result = await discovery(host, fetch).read(host.connection(), claim(host));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.failure).toBe('malformed-response');
  });

  it('refuses another connection, and a workload has no list', async () => {
    const host = createExampleConnectionHost(WORKLOAD, TOKEN);
    const { sent, fetch } = recording();
    const workload = bind(host, fetch, TARGET).discoveryProvider();
    const listed = await rejectionOf(
      workload.discover({ connection: host.connection(), request: claim(host) }),
    );
    expect(String(listed)).toContain('deployment-unavailable');

    const keyed = createExampleConnectionHost({}, KEY);
    const another = await rejectionOf(
      bind(keyed, fetch)
        .discoveryProvider()
        .discover({
          connection: { ...keyed.connection(), id: 'another' },
          request: claim(keyed),
        }),
    );
    expect(String(another)).toContain('reauthorize');
    expect(sent).toEqual([]);
  });
});

describe('a failed listing', () => {
  it.each([
    [401, 'reauthorize'],
    [429, 'quota-exhausted'],
    [503, 'unreachable'],
  ])('reports a %d as %s', async (status, code) => {
    const host = createExampleConnectionHost({}, KEY);
    const { fetch } = recording(() => new Response(KEY, { status }));
    const error: unknown = await bind(host, fetch)
      .discoveryProvider()
      .discover({ connection: host.connection(), request: host.request() })
      .catch((thrown: unknown) => thrown);

    expect((error as Error).message).toBe(code);
    expect((error as { code: string }).code).toBe(code);
  });
});

describe('the conformance suite', () => {
  const frame = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;
  const frames = {
    start: '',
    text: (text: string) =>
      frame({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] }),
    end: frame({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }] }),
    // The API reports a failure inside a stream as a bare JSON chunk, not as an event.
    error: (status: number) =>
      JSON.stringify({ error: { code: status, message: 'failed', status: 'X' } }),
  };

  const adapter = createConnectionAdapter(
    async (wire, adapterContext, prompt, onText) => {
      let end: WireEnd | undefined;
      const connection = createGeminiConnection({
        admission: adapterContext.admission,
        connection: adapterContext.connection,
        request: adapterContext.request,
        fetch: (_url, init) =>
          answerFromWire(
            wire,
            {
              credential: new Headers(init?.headers).get('x-goog-api-key')!,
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
          ...streaming(),
          reportPart: (event) => {
            if (event.type === 'delta' && event.delta.kind === 'text') onText(event.delta.text);
          },
        },
      });
      return end;
    },
    async (wire, asked) => {
      const connection = createGeminiConnection({
        admission: {
          admit: async () => ({ ok: true, handle: { reveal: () => asked.accountId } }),
          dispatch: async (_connection, _request, run) => ({
            ok: true,
            value: await run({ reveal: () => asked.accountId }),
          }),
        },
        connection: asked.connection,
        request: asked.request,
        fetch: async () => {
          const listed = (await wire.discover({ accountId: asked.accountId })) as {
            models: { id: string; capabilities: string[] }[];
          };
          return Response.json({
            models: listed.models.map((model) => ({
              name: `models/${model.id}`,
              supportedGenerationMethods: model.capabilities,
            })),
          });
        },
      });
      return connection.discoveryProvider().discover(asked);
    },
  );

  it('passes every case it declares', async () => {
    const report = await runProviderConformance(adapter);
    expect(report.failed).toEqual([]);
    const passed = report.decisions
      .filter((decision) => decision.status === 'pass')
      .map((decision) => decision.caseId);
    expect(passed).toContain('inference/api/failure-once');
    expect(passed.some((caseId) => caseId.endsWith('discovery-catalog'))).toBe(true);
  });
});
