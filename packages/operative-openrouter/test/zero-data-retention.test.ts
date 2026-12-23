/**
 * `zdr` on the request (COR-3440 AC-1, AC-2) and the refusal when no endpoint qualifies (AC-4).
 * `buildRequest` is the one place a request body is built; both factories and the definition go
 * through it.
 */
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import {
  ProviderError,
  shouldRetryProviderError,
  type GenerateContext,
  type GenerateResponse,
  type ResponseFormat,
} from '@lostgradient/operative/provider-kit';

import {
  createOpenRouterDefinition,
  createOpenRouterProvider,
  createOpenRouterProviderStream,
  OpenRouterNoEligibleEndpointError,
  openRouterRowsFromModels,
  OpenRouterUnsentRequestError,
  type OpenRouterProviderOptions,
  type OpenRouterUnsentReason,
} from '../src/index.ts';
import { servingScripts, type VendorScript } from './chat-completions-fake.ts';

const MODEL = 'z-ai/glm-5';
const OK: VendorScript = { finish: 'stop', text: 'ok' };
const STRICT = { data_collection: 'deny', zdr: true };
const SCHEMA: ResponseFormat = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
    additionalProperties: false,
  },
};

type Mode = 'whole' | 'streamed';
const MODES: readonly Mode[] = ['whole', 'streamed'];

function context(extra: Partial<GenerateContext> = {}): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  return { conversation, step: 0, toolbox: createToolbox([]), ...extra };
}

const streaming = { update: () => {}, messageId: 'message' };

type Options = Omit<OpenRouterProviderOptions, 'client'>;

function call(
  mode: Mode,
  options: Options,
  generateContext: GenerateContext = context(),
): Promise<GenerateResponse> {
  return mode === 'whole'
    ? createOpenRouterProvider(options)(generateContext)
    : createOpenRouterProviderStream(options)({ ...generateContext, streaming });
}

/** A `fetch` that records each request body, fails with `failures` in turn, then answers. */
function recording(failures: readonly (() => Response)[] = [], script: VendorScript = OK) {
  const bodies: Array<Record<string, unknown>> = [];
  const serve = servingScripts(Array.from({ length: 8 }, () => script));
  const queue = [...failures];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push((await new Request(input, init).json()) as Record<string, unknown>);
    return queue.shift()?.() ?? serve(input, init);
  };
  return { bodies, fetch };
}

/** A failure the SDK waits one millisecond to retry. */
function failure(status: number, message: string, errorType?: string) {
  const metadata = errorType === undefined ? {} : { metadata: { error_type: errorType } };
  return () =>
    Response.json(
      { error: { code: status, message, ...metadata } },
      { status, headers: { 'retry-after-ms': '1' } },
    );
}

async function providerOf(options: Partial<Options>, generateContext?: GenerateContext) {
  const { bodies, fetch } = recording();
  await call(
    'whole',
    { model: MODEL, apiKey: 'sk-or-test', fetch, ...options },
    generateContext ?? context(),
  );
  return bodies[0]!['provider'];
}

describe('zdr on the request', () => {
  for (const mode of MODES) {
    it(`carries the flags on each SDK retry, over an allowed data collection, ${mode}`, async () => {
      const { bodies, fetch } = recording([
        failure(429, 'slow down'),
        failure(503, 'Provider is overloaded', 'provider_overloaded'),
      ]);

      await call(mode, {
        model: MODEL,
        apiKey: 'sk-or-test',
        fetch,
        zdr: true,
        dataCollection: 'allow',
      });

      expect(bodies).toHaveLength(3);
      for (const body of bodies) expect(body['provider']).toEqual(STRICT);
      expect(bodies[0]!['stream']).toBe(mode === 'streamed' ? true : undefined);
    });

    it(`also requires the parameters with structured output, ${mode}`, async () => {
      for (const [options, generateContext] of [
        [{ responseFormat: SCHEMA }, context()],
        [{}, context({ responseFormat: SCHEMA })],
        [{ responseFormat: { type: 'json' } as const }, context()],
      ] as const) {
        const { bodies, fetch } = recording([], { finish: 'stop', text: '{"answer":"ok"}' });
        await call(
          mode,
          { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true, ...options },
          generateContext,
        );

        expect(bodies[0]!['response_format']).toBeDefined();
        expect(bodies[0]!['provider']).toEqual({ ...STRICT, require_parameters: true });
      }
    });
  }

  it('asks for no parameter support without a response format', async () => {
    expect(await providerOf({ zdr: true, responseFormat: { type: 'text' } })).toEqual(STRICT);
  });

  it('keeps the flags beside a pinned route that did not ask for its parameters', async () => {
    expect(
      await providerOf({
        zdr: true,
        responseFormat: SCHEMA,
        providerRoute: { name: 'Together', requireParameters: false },
      }),
    ).toEqual({ ...STRICT, order: ['Together'], allow_fallbacks: false, require_parameters: true });
  });

  it("ignores a caller's own provider object", async () => {
    const own = {
      zdr: true,
      provider: { zdr: false, data_collection: 'allow' },
      requestMetadata: { provider: 'mine' },
    };

    expect(await providerOf(own as unknown as Partial<Options>)).toEqual(STRICT);
  });

  for (const value of ['true', 'false', '', 1, 0, null, {}]) {
    it(`treats the malformed value ${JSON.stringify(value)} as required`, async () => {
      const options = { zdr: value, dataCollection: 'allow' } as unknown as Partial<Options>;

      expect(await providerOf(options)).toEqual(STRICT);
    });
  }

  for (const zdr of [false, undefined]) {
    it(`sends no flag when zdr is ${zdr}`, async () => {
      expect(await providerOf({ zdr, dataCollection: 'allow' })).toEqual({
        data_collection: 'allow',
      });
    });
  }

  for (const mode of MODES) {
    it(`reads a zdr the options object only inherits, ${mode}`, async () => {
      const { bodies, fetch } = recording();
      const options = Object.assign(Object.create({ zdr: true }) as Options, {
        model: MODEL,
        apiKey: 'sk-or-test',
        fetch,
      });

      await call(mode, options);

      expect(bodies[0]!['provider']).toEqual(STRICT);
    });
  }

  it('keeps the value it was built with when the caller changes the options', async () => {
    const { bodies, fetch } = recording();
    const options = { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true };
    const generate = createOpenRouterProvider(options);
    options.zdr = false;

    await generate(context());

    expect(bodies[0]!['provider']).toEqual(STRICT);
  });
});

describe('zdr from the definition', () => {
  const definition = createOpenRouterDefinition({ rows: [] });
  const cases = [
    ['the configuration', true, { dataCollection: 'allow' }],
    ['the configuration, over a plugin that says false', true, { zdr: false }],
    ['the plugin configuration', undefined, { zdr: true, dataCollection: 'allow' }],
  ] as const;

  for (const mode of MODES) {
    for (const [name, zdr, plugin] of cases) {
      it(`sends the factory's body when ${name} asks, ${mode}`, async () => {
        const direct = recording();
        await call(mode, { model: MODEL, apiKey: 'sk-or-test', fetch: direct.fetch, zdr: true });
        const { bodies, fetch } = recording();
        const configuration = {
          provider: 'openrouter',
          model: MODEL,
          apiKey: 'sk-or-test',
          fetch,
          zdr,
        };

        await (mode === 'whole'
          ? definition.generate(configuration, plugin)(context())
          : definition.stream(configuration, plugin)({ ...context(), streaming }));

        expect(bodies).toEqual(direct.bodies);
      });
    }
  }

  it('reads a zdr the configuration only inherits', async () => {
    const { bodies, fetch } = recording();
    const configuration = Object.assign(Object.create({ zdr: true }) as { zdr?: boolean }, {
      provider: 'openrouter',
      model: MODEL,
      apiKey: 'sk-or-test',
      fetch,
    });

    await definition.generate(configuration, undefined)(context());

    expect(bodies[0]!['provider']).toEqual(STRICT);
  });
});

// OpenRouter's refusals as public reports quote them; none was recorded from a live call here.
const REFUSALS = [
  'No endpoints found matching your data policy (Zero data retention). Configure: https://openrouter.ai/settings/privacy',
  'No endpoints available matching your guardrail restrictions and data policy. Configure: https://openrouter.ai/settings/privacy',
  'No endpoints found that can handle the requested parameters.',
];

async function errorOf(run: () => Promise<unknown>): Promise<ProviderError> {
  const error = await run().then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ProviderError);
  return error as ProviderError;
}

function expectRefusal(error: ProviderError, message: string): void {
  expect(error).toBeInstanceOf(OpenRouterNoEligibleEndpointError);
  expect((error as OpenRouterNoEligibleEndpointError).model).toBe(MODEL);
  expect(error.message).toContain(`"${MODEL}"`);
  expect(error.message).toContain(message);
  expect(error.retryable).toBe(false);
  expect(shouldRetryProviderError(error)).toBe(false);
  expect(error.statusCode).toBe(404);
}

describe('no qualifying endpoint', () => {
  for (const mode of MODES) {
    for (const status of [404, 503]) {
      for (const message of REFUSALS) {
        it(`is one request and its own error for a ${status}, ${mode}: ${message.slice(0, 60)}`, async () => {
          const refuse = failure(status, message);
          const { bodies, fetch } = recording([refuse, refuse, refuse]);

          const error = await errorOf(() =>
            call(mode, { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true }),
          );

          expect(bodies).toHaveLength(1);
          expectRefusal(error, message);
        });
      }
    }
  }

  it('is the same error when the refusal arrives inside a 200 body, keeping the usage', async () => {
    const script: VendorScript = {
      rawBody: {
        error: { code: 503, message: REFUSALS[0] },
        usage: { prompt_tokens: 2, completion_tokens: 0, total_tokens: 2 },
      },
    };
    const { fetch } = recording([], script);

    const error = await errorOf(() =>
      call('whole', { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true }),
    );

    expectRefusal(error, REFUSALS[0]!);
    expect(error.usage?.prompt).toBe(2);
  });

  it('is the same error when the refusal arrives as a stream event', async () => {
    const script: VendorScript = { rawEvents: [{ error: { code: 503, message: REFUSALS[0] } }] };
    const { fetch } = recording([], script);

    const error = await errorOf(() =>
      call('streamed', { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true }),
    );

    expectRefusal(error, REFUSALS[0]!);
  });

  for (const [status, message] of [
    [400, `${MODEL} is not a valid model ID`],
    [404, `No endpoints found for ${MODEL}.`],
    [404, 'No allowed providers are available for the selected model.'],
    [402, 'Insufficient credits'],
  ] as const) {
    it(`is not reported for "${message}"`, async () => {
      const { fetch } = recording([failure(status, message)]);

      const error = await errorOf(() =>
        call('whole', { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true }),
      );

      expect(error).not.toBeInstanceOf(OpenRouterNoEligibleEndpointError);
      expect(error.statusCode).toBe(status);
    });
  }

  it('is not reported to a caller that did not ask for zdr', async () => {
    const { fetch } = recording([failure(404, REFUSALS[0]!)]);

    const error = await errorOf(() => call('whole', { model: MODEL, apiKey: 'sk-or-test', fetch }));

    expect(error).not.toBeInstanceOf(OpenRouterNoEligibleEndpointError);
  });
});

const ROUTING = 'There is no available model provider that meets your routing requirements';

/** Every attempt the SDK makes gets the same failure. */
async function failing(
  mode: Mode,
  status: number,
  message: string,
  errorType?: string,
): Promise<{ requests: number; error: ProviderError }> {
  const refuse = failure(status, message, errorType);
  const { bodies, fetch } = recording([refuse, refuse, refuse]);
  const error = await errorOf(() =>
    call(mode, { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true }),
  );
  return { requests: bodies.length, error };
}

describe('the documented routing refusal and what only resembles it', () => {
  for (const mode of MODES) {
    it(`does not retry the documented 503, ${mode}`, async () => {
      const { requests, error } = await failing(mode, 503, ROUTING);

      expect(requests).toBe(1);
      expectRefusal(error, ROUTING);
    });

    it(`retries an overload, whatever its message says, ${mode}`, async () => {
      const { requests, error } = await failing(mode, 503, ROUTING, 'provider_overloaded');

      expect(requests).toBe(3);
      expect(error).not.toBeInstanceOf(OpenRouterNoEligibleEndpointError);
      expect(error.retryable).toBe(true);
    });
  }

  it('retries a 503 that says nothing about routing', async () => {
    const { requests, error } = await failing('whole', 503, 'Service temporarily unavailable');

    expect(requests).toBe(3);
    expect(error.retryable).toBe(true);
  });

  for (const message of [
    ROUTING,
    `No endpoints found for ${MODEL}.`,
    `No endpoints found for ${MODEL}. Check your data policy settings.`,
    'Resource not found',
  ]) {
    it(`says a 404 may be either, without guessing: ${message}`, async () => {
      const { error } = await failing('whole', 404, message);

      expect(error).not.toBeInstanceOf(OpenRouterNoEligibleEndpointError);
      expect(error.statusCode).toBe(404);
      expect(error.message).toContain(message);
      expect(error.message).toContain('unknown model, or one with no zero-data-retention endpoint');
    });
  }

  it('says nothing of the model for an image that was not found', async () => {
    const { error } = await failing('whole', 404, 'Image not found', 'image_not_found');

    expect(error.message).not.toContain('unknown model');
  });
});

const PDF_MESSAGE = [
  { type: 'text', text: 'Read this' },
  {
    type: 'document',
    source: { kind: 'data-url', url: 'data:application/pdf;base64,JVBERi0xLjQK' },
    mimeType: 'application/pdf',
  },
] as const;

function documentContext(): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage([...PDF_MESSAGE]);
  return { conversation, step: 0, toolbox: createToolbox([]) };
}

function toolContext(name: string): GenerateContext {
  const tool = createTool({
    name,
    description: 'A tool',
    input: z.object({ query: z.string() }),
    execute: async () => 'ok',
  });
  return context({ toolbox: createToolbox([tool]) });
}

/** A row for `model` that does or does not take documents. */
function rowsTaking(document: boolean): OpenRouterProviderOptions['rows'] {
  return openRouterRowsFromModels({
    data: [
      {
        id: MODEL,
        context_length: 1000,
        pricing: { prompt: '0', completion: '0' },
        architecture: {
          input_modalities: document ? ['text', 'file'] : ['text'],
          output_modalities: ['text'],
        },
      },
    ],
  }).rows;
}

/** Runs `options` and expects no request at all. */
async function unsent(
  mode: Mode,
  options: Partial<Options>,
  generateContext: GenerateContext,
  reason: OpenRouterUnsentReason,
): Promise<ProviderError> {
  const { bodies, fetch } = recording();
  const error = await errorOf(() =>
    call(
      mode,
      { model: MODEL, apiKey: 'sk-or-test', fetch, zdr: true, ...options },
      generateContext,
    ),
  );

  expect(bodies).toEqual([]);
  expect(error).toBeInstanceOf(OpenRouterUnsentRequestError);
  expect((error as OpenRouterUnsentRequestError).reason).toBe(reason);
  expect(error.retryable).toBe(false);
  return error;
}

async function bodyOf(
  mode: Mode,
  options: Partial<Options>,
  generateContext: GenerateContext = context(),
) {
  const { bodies, fetch } = recording();
  await call(mode, { model: MODEL, apiKey: 'sk-or-test', fetch, ...options }, generateContext);
  return bodies[0]!;
}

describe('a request that could reach past the zero-data-retention endpoints', () => {
  for (const mode of MODES) {
    for (const model of [
      '@preset/mine',
      'openai/gpt-4@preset/mine',
      'openrouter/auto',
      'openrouter/fusion',
      'OpenRouter/Auto',
      'typesafe/jev-router',
      'typesafe/jev-router:nitro',
      'nvidia/switchyard',
      '~unbiased/pareto-latest',
      'openai/gpt-5.2:online',
      'openai/gpt-5.2:nitro:online',
      'openai/gpt-5.2:online:free',
      'openai/gpt-5.2:ONLINE',
      'openai/gpt-5.2:batch',
      'z-ai/glm-5:tee',
      'openai/gpt-5.2:anything',
      'openai/gpt-5.2:',
      ' openrouter/auto',
      '~openrouter/auto',
      '~typesafe/jev-router',
      '~nvidia/switchyard',
      'unbiased/pareto-latest',
      // Not a plainly written `author/name`.
      '',
      'glm-5',
      'z-ai/',
      '/glm-5',
      'z-ai/glm-5/extra',
      '~~z-ai/glm-5',
      'openrouter%2Fauto',
      'openai/gpt-5.2%3Aonline',
      'openai/gpt-5.2\uFF1Aonline',
      '\uFF20preset/mine',
      'open\u200Brouter/auto',
      'openai/gpt-5.2\u200B',
      'open\u212Aouter/auto',
    ]) {
      it(`is not sent for the model "${model}", ${mode}`, async () => {
        const error = await unsent(mode, { model }, context(), 'model');

        expect(error.message).toContain(model);
      });
    }

    for (const model of [
      'z-ai/glm-5:free',
      'z-ai/glm-5:nitro',
      'z-ai/glm-5:floor',
      'z-ai/glm-5:exacto',
      'z-ai/glm-5:thinking',
      'z-ai/glm-5:extended',
      'z-ai/glm-5:free:nitro',
      'perplexity/sonar',
      '~anthropic/claude-sonnet-latest',
    ]) {
      it(`is sent for the model "${model}", ${mode}`, async () => {
        const body = await bodyOf(mode, { model, zdr: true });

        expect(body['model']).toBe(model);
      });
    }

    for (const native of [true, false]) {
      it(`is not sent with a document, native file input ${native}, ${mode}`, async () => {
        await unsent(mode, { rows: rowsTaking(native) }, documentContext(), 'document');
      });
    }

    it(`turns the web search plugin off, ${mode}`, async () => {
      const body = await bodyOf(mode, { zdr: true });

      expect(body['plugins']).toEqual([{ id: 'web', enabled: false }]);
      expect(await bodyOf(mode, {})).not.toHaveProperty('plugins');
    });

    for (const name of ['web_search', 'web_search_preview', 'Web_Search', 'openrouter:web_fetch']) {
      it(`is not sent with a tool named ${name}, ${mode}`, async () => {
        const error = await unsent(mode, {}, toolContext(name), 'tool-name');

        expect(error.message).toContain(`"${name}" itself; rename the tool`);
      });
    }
  }

  it('sends an ordinary tool, and a refused name that is not exposed', async () => {
    expect(await bodyOf('whole', { zdr: true }, toolContext('search_web'))).toHaveProperty('tools');
    expect(
      await bodyOf('whole', { zdr: true, toolChoice: 'none' }, toolContext('web_search')),
    ).not.toHaveProperty('tools');
  });

  it('changes nothing for a caller that did not ask for zdr', async () => {
    const model = 'openrouter/auto';
    expect(await bodyOf('whole', { model }, toolContext('web_search'))).toHaveProperty('tools');
    expect(await bodyOf('whole', {}, documentContext())).not.toHaveProperty('plugins');
  });
});
