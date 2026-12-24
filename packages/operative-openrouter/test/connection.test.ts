/**
 * The OpenRouter connection (COR-3280). The real SDK runs; only the host's `fetch` is fake.
 */
import { createToolbox } from 'armorer';
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Conversation } from 'conversationalist';

import {
  answerFromWire,
  createConnectionAdapter,
  createExampleConnectionHost,
  runProviderConformance,
  type ExampleConnectionHost,
  type WireEnd,
} from '@lostgradient/model-connections/testing';
import { createFalloverGenerate } from '@lostgradient/operative';
import {
  ModelConnectionError,
  type GenerateContext,
  type ModelConnectionFetch,
} from '@lostgradient/operative/provider-kit';

import { createOpenRouterConnection } from '../src/connection.ts';
import { isOpenRouterOutputLimitError } from '../src/openrouter-errors.ts';
import { openRouterLengthResponse, openRouterPlainResponse } from './openrouter-fixtures.ts';

const KEY = 'sk-or-v1-canary-one';
const OTHER_KEY = 'sk-or-v1-canary-two';
const PROMPT = 'canary-prompt';
const MODEL = { model: 'meta-llama/llama-3.3-70b-instruct' };

const AMBIENT = {
  OPENAI_API_KEY: 'sk-ambient',
  OPENAI_ADMIN_KEY: 'sk-admin-ambient',
  OPENAI_BASE_URL: 'https://ambient.example',
  OPENAI_ORG_ID: 'org-ambient',
  OPENAI_PROJECT_ID: 'proj-ambient',
  OPENAI_CUSTOM_HEADERS:
    'x-ambient: leaked\nauthorization: Bearer ambient\naccept: text/ambient\nAccept: text/ambient-two\ncontent-type: text/ambient',
  OPENAI_LOG: 'debug',
  OPENROUTER_API_KEY: 'sk-or-ambient',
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

function recording(respond: () => Response = () => Response.json(openRouterPlainResponse)) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const fetch: ModelConnectionFetch = async (url, init) => {
    sent.push({ url, headers: Object.fromEntries(new Headers(init?.headers)) });
    return respond();
  };
  return { sent, fetch };
}

function bind(host: ExampleConnectionHost, fetch: ModelConnectionFetch) {
  return createOpenRouterConnection({
    admission: host.admission,
    connection: host.connection(),
    request: host.request(),
    fetch,
  });
}

describe('an OpenRouter connection', () => {
  it('invokes the endpoint once, billed to the admitted key, with no price it was not told', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { sent, fetch } = recording(() =>
      Response.json({
        ...openRouterPlainResponse,
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      }),
    );
    const response = await bind(host, fetch).generate(MODEL)(context());

    expect(sent.map((request) => request.url)).toEqual([
      'https://openrouter.ai/api/v1/chat/completions',
    ]);
    expect(sent[0]!.headers).toEqual({
      accept: 'application/json',
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
    });
    expect(response.usage).toEqual({ prompt: 1, completion: 2, total: 3 });
  });

  it('keeps the output-limit error class without the response text', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const text = 'canary-answer-cut-short';
    const { fetch } = recording(() =>
      Response.json({
        ...openRouterLengthResponse,
        choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'length' }],
      }),
    );
    const error: unknown = await bind(host, fetch)
      .generate(MODEL)(context())
      .catch((thrown: unknown) => thrown);

    expect(isOpenRouterOutputLimitError(error)).toBe(true);
    const limit = error as Error;
    expect(JSON.stringify([limit.message, Object.entries(limit), limit.cause])).not.toContain(text);
    expect(host.failures).toEqual([]);
  });

  it.each(['generate', 'stream'] as const)(
    'sends the provider route as it was at the %s call, however it changes during admission',
    async (kind) => {
      const host = createExampleConnectionHost({}, KEY);
      const bodies: { provider: unknown }[] = [];
      const fetch: ModelConnectionFetch = async (_url, init) => {
        bodies.push(JSON.parse(init!.body as string) as { provider: unknown });
        // The route is in the request body, so a failed answer is enough.
        return new Response(null, { status: 500 });
      };
      // Read through a prototype, which a plain copy of the object would drop.
      const route = new (class {
        name = 'Together';
        requireParameters = true;
      })();
      const connection = bind(host, fetch);
      const options = { ...MODEL, providerRoute: route };
      const call =
        kind === 'generate'
          ? connection.generate(options)(context())
          : connection.stream(options)({
              ...context(),
              streaming: { update: () => {}, messageId: 'message-1' },
            });
      route.name = 'Changed';
      route.requireParameters = false;
      await call.catch(() => undefined);

      expect(bodies[0]!.provider).toMatchObject({
        order: ['Together'],
        require_parameters: true,
      });
    },
  );

  it('stops a fallover on a context overflow, sending the prompt nowhere else', async () => {
    const first = recording(() =>
      Response.json(
        { error: { code: 400, message: 'context_length_exceeded: canary-vendor-text' } },
        { status: 400 },
      ),
    );
    const second = recording();
    const fallover = createFalloverGenerate({
      retryDelay: 0,
      providers: [
        {
          name: 'first',
          generate: bind(createExampleConnectionHost({}, KEY), first.fetch).generate(MODEL),
        },
        {
          name: 'second',
          generate: bind(createExampleConnectionHost({}, OTHER_KEY), second.fetch).generate(MODEL),
        },
      ],
    });
    const error: unknown = await fallover(context()).catch((thrown: unknown) => thrown);

    expect(first.sent).toHaveLength(1);
    expect(second.sent).toHaveLength(0);
    expect(error).toBeInstanceOf(ModelConnectionError);
    expect((error as ModelConnectionError).classification).toBe('overflow');
    expect((error as Error).message).not.toContain('canary-vendor-text');
  });

  it('keeps an inherited zero-data-retention flag', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const bodies: string[] = [];
    const options = Object.assign(Object.create({ zdr: true }) as { zdr: boolean }, MODEL);
    await bind(host, async (_url, init) => {
      bodies.push(init?.body as string);
      return Response.json(openRouterPlainResponse);
    }).generate(options)(context());

    expect(JSON.parse(bodies[0]!)).toMatchObject({ provider: { zdr: true } });
  });

  it('writes nothing to the console with SDK logging asked for', async () => {
    const written = captureConsole();
    const host = createExampleConnectionHost({}, KEY);
    await bind(host, recording().fetch).generate(MODEL)(context());

    for (const secret of [KEY, PROMPT]) expect(written()).not.toContain(secret);
  });

  it.each([
    [401, 'reauthorize'],
    [402, 'quota-exhausted'],
  ])('records a %d without the key or prompt', async (status, failure) => {
    const host = createExampleConnectionHost({}, KEY);
    const { fetch } = recording(() =>
      Response.json({ error: { message: `${KEY} ${PROMPT}`, code: status } }, { status }),
    );
    const error = (await bind(host, fetch)
      .generate(MODEL)(context())
      .catch((thrown: unknown) => thrown)) as ModelConnectionError;

    expect(error.failure).toBe(failure);
    const seen = JSON.stringify([error.message, error.stack, Object.entries(error), host.failures]);
    for (const secret of [KEY, PROMPT]) expect(seen).not.toContain(secret);
  });

  it.each([
    ['plan', { auth: 'plan', billing: 'plan' }],
    ['platform billing', { billing: 'platform' }],
  ] as const)('refuses a %s descriptor', (_name, overrides) => {
    const host = createExampleConnectionHost(overrides, KEY);

    expect(() => bind(host, recording().fetch)).toThrow(ModelConnectionError);
    expect(host.reads).toEqual([]);
  });

  it('sends nothing for a credential revoked between selection and send', async () => {
    const host = createExampleConnectionHost({}, KEY);
    const { sent, fetch } = recording();
    const generate = bind(host, fetch).generate(MODEL);
    const real = context();
    const toOpenAITools = real.toolbox.toOpenAITools.bind(real.toolbox);
    real.toolbox.toOpenAITools = async () => {
      host.revoke();
      return toOpenAITools();
    };
    const error = (await generate(real).catch((thrown: unknown) => thrown)) as ModelConnectionError;

    expect(error.reason).toBe('not-a-member');
    expect(sent).toEqual([]);
  });

  it('gives two accounts their own key', async () => {
    const { sent, fetch } = recording();
    for (const key of [KEY, OTHER_KEY]) {
      await bind(createExampleConnectionHost({}, key), fetch).generate(MODEL)(context());
    }

    expect(sent.map((request) => request.headers['authorization'])).toEqual([
      `Bearer ${KEY}`,
      `Bearer ${OTHER_KEY}`,
    ]);
  });

  it.each(['apiKey', 'client', 'fetch'])('refuses a model call that sets %s', (option) => {
    const connection = bind(createExampleConnectionHost({}, KEY), recording().fetch);

    expect(() => connection.generate({ ...MODEL, [option]: 'x' })).toThrow(option);
  });
});

describe('the conformance suite', () => {
  const chunk = (delta: object, finishReason: string | null = null) =>
    `data: ${JSON.stringify({ id: 'c', model: MODEL.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
  const frames = {
    start: '',
    text: (text: string) => chunk({ content: text }),
    end: `${chunk({}, 'stop')}data: [DONE]\n\n`,
    error: (status: number) =>
      `data: ${JSON.stringify({ error: { code: status, message: 'failed' } })}\n\n`,
  };

  const adapter = createConnectionAdapter(async (wire, adapterContext, prompt, onText) => {
    let end: WireEnd | undefined;
    const connection = createOpenRouterConnection({
      admission: adapterContext.admission,
      connection: adapterContext.connection,
      request: adapterContext.request,
      fetch: (_url, init) =>
        answerFromWire(
          wire,
          {
            credential: new Headers(init?.headers).get('authorization')!.slice('Bearer '.length),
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
    const passed = report.decisions
      .filter((decision) => decision.status === 'pass')
      .map((decision) => decision.caseId);
    expect(passed).toContain('inference/api/failure-once');
  });
});
