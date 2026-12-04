/**
 * What a request to OpenRouter carries (AC2, AC3, AC4, AC10) and how a response that stops early
 * is returned (AC11).
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import type { BackendDescriptor, GenerateContext } from '@lostgradient/operative/provider-kit';

import {
  createOpenRouterDefinition,
  createOpenRouterProvider,
  createOpenRouterProviderStream,
  OpenRouterOutputLimitError,
  openRouterSeedRows,
} from '../src/index.ts';
import {
  openRouterLengthResponse,
  openRouterPlainResponse,
  openRouterStreamLengthChunks,
  openRouterStreamPlainChunks,
} from './openrouter-fixtures.ts';
import {
  asBothClients,
  createMockOpenRouterClient,
  createMockOpenRouterStreamingClient,
  steeringFor,
} from './openrouter-mock-clients.ts';

const rows = openRouterSeedRows();
const reasoningRow = rows.find((row) => row.effort.nativeMapping === 'native')!;
const plainRow = rows.find((row) => row.effort.nativeMapping === 'unsupported')!;

function context(overrides: Partial<GenerateContext> = {}): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  return { conversation, step: 0, toolbox: createToolbox([]), ...overrides };
}

function streamContext(overrides: Partial<GenerateContext> = {}) {
  return { ...context(overrides), streaming: { update: () => {}, messageId: 'message' } };
}

/** A `fetch` that records the request and answers with `respond`. */
function recordingFetch(respond: () => Response) {
  const requests: Request[] = [];
  const bodies: Array<Record<string, unknown>> = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    bodies.push(JSON.parse(await request.clone().text()) as Record<string, unknown>);
    return respond();
  };
  return { fetch, requests, bodies };
}

function sse(chunks: readonly unknown[]): Response {
  const body = [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), 'data: [DONE]\n\n'];
  return new Response(body.join(''), { headers: { 'content-type': 'text/event-stream' } });
}

describe('the request to OpenRouter', () => {
  it('goes to the Chat Completions endpoint with the key as a bearer token and the model verbatim', async () => {
    for (const model of ['anthropic/claude-sonnet-4.5', 'meta-llama/llama-3.3-70b-instruct:free']) {
      const { fetch, requests, bodies } = recordingFetch(() =>
        Response.json(openRouterPlainResponse),
      );

      const response = await createOpenRouterProvider({ model, apiKey: 'sk-or-test', fetch })(
        context(),
      );

      expect(response.content).toBe('Hello from OpenRouter!');
      expect(response.metadata?.['providerResponse']).toEqual({
        id: 'gen-plain',
        model: 'anthropic/claude-sonnet-4.5',
        provider: 'Anthropic',
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(requests[0]!.method).toBe('POST');
      expect(requests[0]!.headers.get('authorization')).toBe('Bearer sk-or-test');
      expect(bodies[0]!['model']).toBe(model);
      expect(Object.hasOwn(bodies[0]!, 'stream_options')).toBe(false);
    }
  });

  it('pins an explicit upstream route and requires parameter support without fallback', async () => {
    const recorder = recordingFetch(() => Response.json(openRouterPlainResponse));

    await createOpenRouterProvider({
      model: 'anthropic/claude-sonnet-4.5',
      apiKey: 'sk-or-test',
      fetch: recorder.fetch,
      providerRoute: { name: 'Anthropic', requireParameters: true },
    })(context());

    expect(recorder.bodies[0]!['provider']).toEqual({
      data_collection: 'deny',
      order: ['Anthropic'],
      allow_fallbacks: false,
      require_parameters: true,
    });
  });

  it('snapshots the explicit upstream route before asynchronous tool conversion', async () => {
    const recorder = recordingFetch(() => Response.json(openRouterPlainResponse));
    const route = { name: 'Anthropic', requireParameters: true };
    let beginToolConversion!: () => void;
    let unblockToolConversion!: () => void;
    const toolConversionStarted = new Promise<void>((resolve) => {
      beginToolConversion = resolve;
    });
    const toolConversion = new Promise<void>((resolve) => {
      unblockToolConversion = resolve;
    });
    const toolbox = {
      toOpenAITools: async () => {
        beginToolConversion();
        await toolConversion;
        return [];
      },
    } as unknown as GenerateContext['toolbox'];

    const request = createOpenRouterProvider({
      model: 'anthropic/claude-sonnet-4.5',
      apiKey: 'sk-or-test',
      fetch: recorder.fetch,
      providerRoute: route,
    })(context({ toolbox }));
    await toolConversionStarted;
    route.name = 'Google AI Studio';
    route.requireParameters = false;
    unblockToolConversion();
    await request;

    expect(recorder.bodies[0]!['provider']).toEqual({
      data_collection: 'deny',
      order: ['Anthropic'],
      allow_fallbacks: false,
      require_parameters: true,
    });
  });

  it('sends no stream_options on a streamed request, and reads the stream the SDK parses', async () => {
    const { fetch, requests, bodies } = recordingFetch(() => sse(openRouterStreamPlainChunks));

    const response = await createOpenRouterProviderStream({
      model: 'anthropic/claude-sonnet-4.5',
      apiKey: 'sk-or-test',
      fetch,
    })(streamContext());

    expect(requests[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(bodies[0]!['stream']).toBe(true);
    expect(Object.hasOwn(bodies[0]!, 'stream_options')).toBe(false);
    expect(response.content).toBe('Hello from OpenRouter!');
    expect(response.metadata?.['providerResponse']).toEqual({
      id: 'gen-stream',
      model: 'anthropic/claude-sonnet-4.5',
      provider: 'Anthropic',
    });
    expect(response.usage).toEqual({ prompt: 10, completion: 5, total: 15 });
  });

  it('sends no attribution header, and no OpenAI organization or project header', async () => {
    const previousOrganization = process.env['OPENAI_ORG_ID'];
    const previousProject = process.env['OPENAI_PROJECT_ID'];
    const previousApiKey = process.env['OPENAI_API_KEY'];
    process.env['OPENAI_ORG_ID'] = 'org-from-the-environment';
    process.env['OPENAI_PROJECT_ID'] = 'proj-from-the-environment';
    process.env['OPENAI_API_KEY'] = 'sk-an-openai-key';
    try {
      const { fetch, requests } = recordingFetch(() => Response.json(openRouterPlainResponse));

      await createOpenRouterProvider({
        model: 'anthropic/claude-sonnet-4.5',
        apiKey: 'sk-or-test',
        fetch,
      })(context());

      const names = [...requests[0]!.headers.keys()];
      for (const forbidden of ['http-referer', 'x-openrouter-title', 'x-title']) {
        expect(names).not.toContain(forbidden);
      }
      expect(names).not.toContain('openai-organization');
      expect(names).not.toContain('openai-project');
      expect(requests[0]!.headers.get('authorization')).toBe('Bearer sk-or-test');
    } finally {
      if (previousOrganization === undefined) delete process.env['OPENAI_ORG_ID'];
      else process.env['OPENAI_ORG_ID'] = previousOrganization;
      if (previousProject === undefined) delete process.env['OPENAI_PROJECT_ID'];
      else process.env['OPENAI_PROJECT_ID'] = previousProject;
      if (previousApiKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previousApiKey;
    }
  });

  it('fails as a 401 ProviderError, without a request, when no key is configured', async () => {
    const { fetch, requests } = recordingFetch(() => Response.json(openRouterPlainResponse));

    const error = await createOpenRouterProvider({ model: 'anthropic/claude-sonnet-4.5', fetch })(
      context(),
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      name: 'ProviderError',
      provider: 'openrouter',
      statusCode: 401,
      retryable: false,
    });
    expect(requests).toHaveLength(0);
  });
});

describe('the data-collection policy', () => {
  const definition = createOpenRouterDefinition({ rows });

  it('is deny by default, whole and streamed', async () => {
    const whole = createMockOpenRouterClient([openRouterPlainResponse]);
    const streamed = createMockOpenRouterStreamingClient([openRouterStreamPlainChunks]);

    await definition.generate(
      { provider: 'openrouter', model: plainRow.model, client: asBothClients(whole) },
      {},
    )(context());
    await definition.stream(
      { provider: 'openrouter', model: plainRow.model, client: asBothClients(streamed) },
      {},
    )(streamContext());

    expect(whole._calls[0]!['provider']).toEqual({ data_collection: 'deny' });
    expect(streamed._calls[0]!['provider']).toEqual({ data_collection: 'deny' });
  });

  it('is allow when the plugin configuration says allow', async () => {
    const whole = createMockOpenRouterClient([openRouterPlainResponse]);
    const streamed = createMockOpenRouterStreamingClient([openRouterStreamPlainChunks]);

    await definition.generate(
      { provider: 'openrouter', model: plainRow.model, client: asBothClients(whole) },
      { dataCollection: 'allow' },
    )(context());
    await definition.stream(
      { provider: 'openrouter', model: plainRow.model, client: asBothClients(streamed) },
      { dataCollection: 'allow' },
    )(streamContext());

    expect(whole._calls[0]!['provider']).toEqual({ data_collection: 'allow' });
    expect(streamed._calls[0]!['provider']).toEqual({ data_collection: 'allow' });
  });

  it('stays deny for anything but the exact value allow', async () => {
    for (const dataCollection of ['ALLOW', 'yes', '', undefined]) {
      const whole = createMockOpenRouterClient([openRouterPlainResponse]);

      await definition.generate(
        { provider: 'openrouter', model: plainRow.model, client: asBothClients(whole) },
        {
          dataCollection,
        } as never,
      )(context());

      expect(whole._calls[0]!['provider']).toEqual({ data_collection: 'deny' });
    }
  });

  it('uses the definition client unless the configuration injects its own', async () => {
    const definitionClient = createMockOpenRouterClient([openRouterPlainResponse]);
    const configurationClient = createMockOpenRouterClient([openRouterPlainResponse]);
    const withClient = createOpenRouterDefinition({
      rows,
      client: asBothClients(definitionClient),
    });

    await withClient.generate({ provider: 'openrouter', model: plainRow.model }, {})(context());
    await withClient.generate(
      { provider: 'openrouter', model: plainRow.model, client: asBothClients(configurationClient) },
      {},
    )(context());

    expect(definitionClient._calls).toHaveLength(1);
    expect(configurationClient._calls).toHaveLength(1);
  });
});

describe('reasoning effort', () => {
  const noRows: readonly BackendDescriptor[] = [];

  async function whole(
    model: string,
    options: { rows: readonly BackendDescriptor[]; effort?: 'high'; steered?: 'low' },
  ) {
    const client = createMockOpenRouterClient([openRouterPlainResponse]);
    const response = await createOpenRouterProvider({
      model,
      client,
      rows: options.rows,
      ...(options.effort === undefined ? {} : { effort: options.effort }),
    })(context(options.steered === undefined ? {} : { steering: steeringFor(options.steered) }));
    return { request: client._calls[0]!, response };
  }

  it('is sent as reasoning.effort with the same tier name for a row that takes reasoning', async () => {
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      const client = createMockOpenRouterClient([openRouterPlainResponse]);

      const response = await createOpenRouterProvider({ model: reasoningRow.model, client, rows })(
        context({ steering: steeringFor(effort) }),
      );

      expect(client._calls[0]!['reasoning']).toEqual({ effort });
      expect(response.metadata?.['effectiveEffort']).toBe(effort);
    }
  });

  it('prefers the steered tier to the configured one, and uses the configured one otherwise', async () => {
    const steered = await whole(reasoningRow.model, { rows, effort: 'high', steered: 'low' });
    const configured = await whole(reasoningRow.model, { rows, effort: 'high' });

    expect(steered.request['reasoning']).toEqual({ effort: 'low' });
    expect(configured.request['reasoning']).toEqual({ effort: 'high' });
    expect(configured.response.metadata?.['effectiveEffort']).toBe('high');
  });

  it('is omitted, and reported as none, for a row without reasoning and for a model with no row', async () => {
    const withoutReasoning = await whole(plainRow.model, { rows, effort: 'high', steered: 'low' });
    const withoutRow = await whole('someone/unlisted-model', {
      rows,
      effort: 'high',
      steered: 'low',
    });
    const withoutRows = await whole(reasoningRow.model, { rows: noRows, effort: 'high' });

    for (const { request, response } of [withoutReasoning, withoutRow, withoutRows]) {
      expect(Object.hasOwn(request, 'reasoning')).toBe(false);
      expect(response.metadata?.['effectiveEffort']).toBe('none');
    }
  });

  it('never sends the top-level reasoning_effort, whole or streamed', async () => {
    const client = createMockOpenRouterClient([openRouterPlainResponse]);
    const streamed = createMockOpenRouterStreamingClient([openRouterStreamPlainChunks]);

    await createOpenRouterProvider({ model: reasoningRow.model, client, rows, effort: 'high' })(
      context(),
    );
    await createOpenRouterProviderStream({
      model: reasoningRow.model,
      client: streamed,
      rows,
      effort: 'high',
    })(streamContext());

    expect(Object.hasOwn(client._calls[0]!, 'reasoning_effort')).toBe(false);
    expect(Object.hasOwn(streamed._calls[0]!, 'reasoning_effort')).toBe(false);
    expect(streamed._calls[0]!['reasoning']).toEqual({ effort: 'high' });
  });
});

describe('a response that stops at the length limit with no content (COR-3028)', () => {
  async function rejection(run: () => Promise<unknown>): Promise<unknown> {
    return run().then(
      () => undefined,
      (caught: unknown) => caught,
    );
  }

  it('is a non-retryable output-limit error carrying the billed usage, whole', async () => {
    const client = createMockOpenRouterClient([openRouterLengthResponse]);

    const error = await rejection(() =>
      createOpenRouterProvider({ model: reasoningRow.model, client, rows, maximumTokens: 1 })(
        context(),
      ),
    );

    expect(client._calls[0]!['max_tokens']).toBe(1);
    expect(error).toBeInstanceOf(OpenRouterOutputLimitError);
    expect(error).toMatchObject({
      retryable: false,
      usage: { completion: 1, reportedCost: 0.00001 },
    });
  });

  it('is a non-retryable output-limit error carrying the billed usage, streamed', async () => {
    const client = createMockOpenRouterStreamingClient([openRouterStreamLengthChunks]);

    const error = await rejection(() =>
      createOpenRouterProviderStream({ model: reasoningRow.model, client, rows, maximumTokens: 1 })(
        streamContext(),
      ),
    );

    expect(error).toBeInstanceOf(OpenRouterOutputLimitError);
    expect(error).toMatchObject({
      retryable: false,
      usage: { completion: 1, reportedCost: 0.00001 },
    });
  });
});
