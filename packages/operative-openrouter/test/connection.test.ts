/**
 * The OpenRouter connection (COR-3280). The real SDK runs; only the host's `fetch` is fake.
 */
import { createToolbox } from 'armorer';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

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
  OPENAI_CUSTOM_HEADERS: 'x-ambient: leaked\nauthorization: Bearer ambient',
  OPENAI_LOG: 'debug',
  OPENROUTER_API_KEY: 'sk-or-ambient',
};
const previous = new Map<string, string | undefined>();
beforeEach(() => {
  for (const [name, value] of Object.entries(AMBIENT)) {
    previous.set(name, Bun.env[name]);
    Bun.env[name] = value;
  }
});
afterEach(() => {
  for (const [name, value] of previous) {
    if (value === undefined) delete Bun.env[name];
    else Bun.env[name] = value;
  }
});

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
    const { fetch } = recording(() => Response.json(openRouterLengthResponse));
    const error: unknown = await bind(host, fetch)
      .generate(MODEL)(context())
      .catch((thrown: unknown) => thrown);

    expect(isOpenRouterOutputLimitError(error)).toBe(true);
    expect(host.failures).toEqual([]);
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
