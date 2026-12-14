/**
 * COR-3126 AC1, AC2 and AC4: what a ChatGPT plan request carries (its own token, and only what the
 * plan endpoint takes), the model list, and the fake's refusals of what the endpoint refuses.
 */
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import type { GenerateContext, GenerateResponse } from '@lostgradient/operative/provider-kit';
import { ProviderError } from '@lostgradient/operative/provider-kit';

import { listOpenAIPlanModels } from '../src/openai-plan.ts';
import type { OpenAIResponsesProviderOptions } from '../src/openai-responses-types.ts';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
} from '../src/openai-responses.ts';
import { createResponsesFake, PLAN_REJECTED_FIELDS } from './responses-fake.ts';

type Mode = 'whole' | 'streamed';
const MODES: readonly Mode[] = ['whole', 'streamed'];

function context(extra: Partial<GenerateContext> = {}): GenerateContext {
  const conversation = new Conversation();
  conversation.appendSystemMessage('Be brief.');
  conversation.appendUserMessage('Hi');
  return { conversation, step: 0, toolbox: createToolbox([]), ...extra };
}

/** One plan call in either mode, over an SDK client. */
function planCall(
  mode: Mode,
  client: unknown,
  token: () => string | Promise<string>,
  options: Partial<OpenAIResponsesProviderOptions> = {},
  generateContext: GenerateContext = context(),
): Promise<GenerateResponse> {
  const settings = { model: 'gpt-5', client, token, ...options } as never;
  if (mode === 'whole') return createOpenAIResponsesProvider(settings)(generateContext);
  return createOpenAIResponsesProviderStream(settings)({
    ...generateContext,
    streaming: { messageId: 'm', update: () => {} },
  });
}

describe('the token (AC1)', () => {
  for (const mode of MODES) {
    it(`calls the function once before every request and sends each result as its own bearer token, ${mode}`, async () => {
      const values = ['token-one', 'token-two', 'token-three'];
      let calls = 0;
      const fake = createResponsesFake([{ text: 'a' }, { text: 'b' }, { text: 'c' }], {
        plan: true,
      });
      // The SDK client holds the API key `sk-test`: the per-request header must replace it.
      const client = fake.sdk();
      const token = async () => values[calls++]!;

      for (let request = 0; request < 3; request += 1) {
        await planCall(mode, client, token);
      }

      expect(calls).toBe(3);
      expect(fake.requests.map((request) => request.headers.get('authorization'))).toEqual(
        values.map((value) => `Bearer ${value}`),
      );
    });
  }

  for (const [name, build] of [
    ['whole', createOpenAIResponsesProvider],
    ['stream', createOpenAIResponsesProviderStream],
  ] as const) {
    it(`throws a TypeError when token and apiKey are both given, ${name} factory`, () => {
      expect(() =>
        (build as (options: unknown) => unknown)({
          model: 'gpt-5',
          token: () => 'secret-token',
          apiKey: 'sk-secret',
        }),
      ).toThrow(TypeError);
    });
  }

  it('names neither value in the TypeError', () => {
    let message = '';
    try {
      createOpenAIResponsesProvider({
        model: 'gpt-5',
        token: () => 'secret-token',
        apiKey: 'sk-secret',
      } as never);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('secret');
  });

  it('throws a TypeError for a token that is not a function', () => {
    expect(() => createOpenAIResponsesProvider({ model: 'gpt-5', token: 'abc' } as never)).toThrow(
      TypeError,
    );
  });
});

describe('the plan request (AC2)', () => {
  for (const mode of MODES) {
    it(`always streams with store false and input items, and sends none of the rejected fields, ${mode}`, async () => {
      const fake = createResponsesFake([{ text: 'ok' }], { plan: true });

      const response = await planCall(
        mode,
        fake.sdk(),
        () => 'plan-token',
        {
          maximumTokens: 50,
          temperature: 0.3,
          topP: 0.9,
          requestMetadata: { run: 'a' },
          stopSequences: ['STOP'],
        },
        context({ maximumTokens: 20 }),
      );

      // The fake answers 400 to a rejected field, so a clean answer says none was sent; read the
      // body too, so a regression names itself.
      const body = fake.requests[0]!.body;
      expect(response.content).toBe('ok');
      expect(body['stream']).toBe(true);
      expect(body['store']).toBe(false);
      expect(Array.isArray(body['input'])).toBe(true);
      for (const field of PLAN_REJECTED_FIELDS) expect(body).not.toHaveProperty(field);
      expect(body['instructions']).toBe('Be brief.');
      const items = body['input'] as Array<Record<string, unknown>>;
      expect(items.some((item) => item['role'] === 'system')).toBe(false);
      expect(response.metadata?.['droppedParameters']).toEqual([
        'maximumTokens',
        'requestMetadata',
        'stopSequences',
        'temperature',
        'topP',
      ]);
    });

    it(`keeps strict tool schemas when supported and opts out for record parameters, ${mode}`, async () => {
      const fake = createResponsesFake([{ text: 'ok' }], { plan: true });
      const toolbox = createToolbox([
        createTool({
          name: 'find',
          description: 'Find a record by its ID.',
          input: z.strictObject({ id: z.string() }),
          execute: ({ id }) => Promise.resolve(id),
        }),
        createTool({
          name: 'save',
          description: 'Save the named values.',
          input: z.object({ values: z.record(z.string(), z.string()) }),
          execute: ({ values }) => Promise.resolve(Object.keys(values)),
        }),
      ]);

      await planCall(mode, fake.sdk(), () => 'plan-token', {}, context({ toolbox }));
      expect(fake.requests[0]?.body['tools']).toMatchObject([
        { name: 'find', strict: true },
        {
          name: 'save',
          strict: false,
          parameters: { properties: { values: { propertyNames: { type: 'string' } } } },
        },
      ]);
    });

    it(`names only the settings that were set, and drops the per-step cap, ${mode}`, async () => {
      const fake = createResponsesFake([{ text: 'ok' }, { text: 'ok' }], { plan: true });

      const none = await planCall(mode, fake.sdk(), () => 'plan-token');
      const perStep = await planCall(
        mode,
        fake.sdk(),
        () => 'plan-token',
        {},
        context({ maximumTokens: 7 }),
      );

      expect(none.metadata).not.toHaveProperty('droppedParameters');
      expect(perStep.metadata?.['droppedParameters']).toEqual(['maximumTokens']);
    });

    it(`sends a configured slug unchanged as the model, ${mode}`, async () => {
      const fake = createResponsesFake([{ text: 'ok' }, { text: 'ok' }], { plan: true });
      // `o` is an alias for `o3` on the API-key path; on a plan the slug is the plan's own.
      await planCall(mode, fake.sdk(), () => 'plan-token', { model: 'o' });
      await planCall(mode, fake.sdk(), () => 'plan-token', { model: 'gpt-5.2-codex' });
      expect(fake.requests.map((request) => request.body['model'])).toEqual(['o', 'gpt-5.2-codex']);
    });
  }

  it('leaves the API-key request as it was: whole, with the cap and the alias resolved', async () => {
    const fake = createResponsesFake([{ text: 'ok' }]);
    await createOpenAIResponsesProvider({
      model: 'o',
      client: fake.sdk(),
      maximumTokens: 50,
    })(context());
    expect(fake.requests[0]!.body['model']).toBe('o3');
    expect(fake.requests[0]!.body['max_output_tokens']).toBe(50);
    expect(fake.requests[0]!.body['stream']).toBeUndefined();
  });
});

describe('the plan fake refuses what the endpoint refuses (AC8)', () => {
  const refusal = async (body: Record<string, unknown>) => {
    const fake = createResponsesFake([{ text: 'never served' }], { plan: true });
    const response = await fake.fetch('https://plan.invalid/v1/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer plan-token' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const valid = { model: 'gpt-5', input: [], store: false, stream: true };

  it('accepts a request with none of the above', async () => {
    const fake = createResponsesFake([{ text: 'served' }], { plan: true });
    const response = await fake.fetch('https://plan.invalid/v1/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer plan-token' },
      body: JSON.stringify(valid),
    });
    expect(response.status).toBe(200);
  });

  for (const field of PLAN_REJECTED_FIELDS) {
    it(`answers 400 unsupported_capability naming ${field}`, async () => {
      const { status, body } = await refusal({
        ...valid,
        [field]: field === 'temperature' ? 0.2 : 'x',
      });
      expect(status).toBe(400);
      expect(body['error']).toMatchObject({
        code: 'subscription_sharing_unsupported_capability',
        param: field,
      });
    });
  }

  it('answers 400 to a system-role input item', async () => {
    const { status, body } = await refusal({
      ...valid,
      input: [{ type: 'message', role: 'system', content: 'x' }],
    });
    expect(status).toBe(400);
    expect(body['error']).toMatchObject({
      code: 'subscription_sharing_unsupported_capability',
      param: 'input',
    });
  });

  it('answers 400 to a request that does not stream', async () => {
    const { status, body } = await refusal({ ...valid, stream: false });
    expect(status).toBe(400);
    expect(body['error']).toMatchObject({ param: 'stream' });
  });

  it('answers 400 to a request that does not set store to false', async () => {
    const { status, body } = await refusal({ ...valid, store: true });
    expect(status).toBe(400);
    expect(body['error']).toMatchObject({ param: 'store' });
  });

  it('answers 400 to input that is not an array', async () => {
    const { status, body } = await refusal({ ...valid, input: 'hello' });
    expect(status).toBe(400);
    expect(body['error']).toMatchObject({ param: 'input' });
  });
});

describe('the model list (AC4)', () => {
  const models = {
    models: [
      { slug: 'gpt-5.2-codex', display_name: 'GPT-5.2 Codex', visibility: 'list' },
      { slug: 'internal-only', display_name: 'Internal', visibility: 'hide' },
      { slug: 'gpt-5-mini', visibility: 'list' },
      { slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' },
    ],
  };

  it('sends GET {baseURL}/models with the token and returns the listed models in order', async () => {
    const fake = createResponsesFake([{ rawBody: models }]);

    const listed = await listOpenAIPlanModels({
      token: 'plan-token',
      fetch: fake.fetch,
      baseURL: 'https://plan.invalid/v1/',
    });

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({
      url: 'https://plan.invalid/v1/models',
      method: 'GET',
    });
    expect(fake.requests[0]!.headers.get('authorization')).toBe('Bearer plan-token');
    expect(listed).toEqual([
      { slug: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex' },
      { slug: 'gpt-5-mini', displayName: 'gpt-5-mini' },
      { slug: 'gpt-5', displayName: 'GPT-5' },
    ]);
  });

  it('defaults the base URL to the OpenAI API root', async () => {
    const fake = createResponsesFake([{ rawBody: models }]);
    await listOpenAIPlanModels({ token: 'plan-token', fetch: fake.fetch });
    expect(fake.requests[0]!.url).toBe('https://api.openai.com/v1/models');
  });

  it('hands the abort signal to the request', async () => {
    const controller = new AbortController();
    let received: AbortSignal | null | undefined;
    await listOpenAIPlanModels({
      token: 'plan-token',
      signal: controller.signal,
      fetch: async (_input, init) => {
        received = init?.signal;
        return Response.json(models);
      },
    });
    expect(received).toBe(controller.signal);
  });

  it('fails a body with no models array as a ProviderError', async () => {
    const fake = createResponsesFake([{ rawBody: { data: [] } }]);
    const error = await listOpenAIPlanModels({ token: 'plan-token', fetch: fake.fetch }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toContain('no models array');
  });

  it('fails a body that is not JSON as a ProviderError', async () => {
    const error = await listOpenAIPlanModels({
      token: 'plan-token',
      fetch: async () => new Response('<html>', { status: 200 }),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
  });
});
