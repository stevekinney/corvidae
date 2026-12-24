import { describe, expect, it } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import {
  createModelConnectionBinding,
  ModelConnectionError,
  snapshotConnectionModelOptions,
  type ModelConnectionAdmission,
  type ModelConnectionDescriptor,
  type ModelConnectionRequest,
  type ModelConnectionRules,
} from './connection-binding.ts';
import { ProviderError, ToolCallParseError } from './errors.ts';
import { classifyProviderError } from './fallover/classify-error.ts';
import { ProviderStopError } from './provider-stop.ts';

const connection: ModelConnectionDescriptor = {
  id: 'connection-1',
  revision: 1,
  runtime: 'hosted',
  auth: 'api-key',
  billing: 'api-key',
  purpose: 'model-inference',
};
const request: ModelConnectionRequest = {
  principal: 'user-1',
  workspace: 'workspace-1',
  deployment: 'hosted-eu',
};
const rules: ModelConnectionRules = {
  provider: 'example',
  baseURL: 'https://api.example/v1',
  accepts: ['api-key/api-key'],
  forwardHeaders: ['content-type'],
  authorize: (headers, credential) => headers.set('authorization', `Bearer ${credential}`),
};

function admitting(credential: string | undefined = 'secret') {
  const admitted: ModelConnectionDescriptor[] = [];
  const admission: ModelConnectionAdmission<ModelConnectionDescriptor, ModelConnectionRequest> = {
    admit: async (descriptor) => {
      admitted.push(descriptor);
      return { ok: true, handle: { reveal: () => credential } };
    },
    dispatch: async (_descriptor, _request, run) => {
      try {
        return { ok: true, value: await run({ reveal: () => credential }) };
      } catch (error) {
        const failure = (error as { code: string }).code;
        return { ok: false, record: { reason: 'provider-failure', failure } };
      }
    },
  };
  return { admission, admitted };
}

function bind(options: {
  admission?: ReturnType<typeof admitting>['admission'];
  descriptor?: ModelConnectionDescriptor;
  overrides?: Partial<ModelConnectionRules>;
  response?: () => Response;
}) {
  const sent: string[] = [];
  const binding = createModelConnectionBinding(
    {
      admission: options.admission ?? admitting().admission,
      connection: options.descriptor ?? connection,
      request,
      fetch: async (url) => {
        sent.push(url);
        return options.response?.() ?? new Response('{}');
      },
    },
    { ...rules, ...options.overrides },
  );
  return { binding, sent };
}

describe('the gate', () => {
  it.each([
    'https://other.example/v1/chat',
    'http://api.example/v1/chat',
    'https://user:password@api.example/v1/chat',
    'https://api.example/v2/chat',
    'https://api.example/v1/../admin',
    'not a url',
  ])('refuses %s before it admits anything', async (url) => {
    const { admission, admitted } = admitting();
    const { binding, sent } = bind({ admission });
    const gate = binding.gate(undefined);

    expect(String(await rejectionOf(gate.fetch(url)))).toContain('destination-refused');
    expect(sent).toEqual([]);
    expect(admitted).toEqual([]);
  });

  it('keeps the descriptor it was given, however the caller changes it', async () => {
    const descriptor = { ...connection };
    const { admission, admitted } = admitting();
    const { binding } = bind({ admission, descriptor });
    descriptor.revision = 2;
    await binding.gate(undefined).fetch('https://api.example/v1/chat');

    expect(admitted.map((seen) => seen.revision)).toEqual([1]);
  });

  it.each([
    ['a value no header can carry', 'sec\nret', 'credential-refused'],
    ['an empty credential', ' ', 'credential-unavailable'],
  ])('refuses %s', async (_name, credential, reason) => {
    const { binding, sent } = bind({ admission: admitting(credential).admission });

    const refused = await rejectionOf(binding.gate(undefined).fetch('https://api.example/v1/chat'));
    expect(String(refused)).toContain(reason);
    expect(sent).toEqual([]);
  });

  it('sends nothing for a signal aborted while the admission awaited', async () => {
    const controller = new AbortController();
    const { admission } = admitting();
    const { binding, sent } = bind({
      admission: {
        ...admission,
        admit: async (descriptor, claim) => {
          const admitted = await admission.admit(descriptor, claim);
          controller.abort();
          return admitted;
        },
      },
    });

    const cancelled = await rejectionOf(
      binding.gate(controller.signal).fetch('https://api.example/v1/chat'),
    );
    expect(String(cancelled)).toContain('cancelled');
    expect(sent).toEqual([]);
  });
});

describe('a call', () => {
  it('reports an admission that throws as unavailable, without its text', async () => {
    const { admission } = admitting();
    const { binding } = bind({
      admission: {
        ...admission,
        dispatch: () => Promise.reject(new Error('secret')),
      },
    });
    const error: unknown = await binding
      .call(undefined, async () => ({ content: '', toolCalls: [] }))
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ModelConnectionError);
    expect((error as ModelConnectionError).reason).toBe('authority-unavailable');
    expect((error as Error).message).not.toContain('secret');
    expect((error as ModelConnectionError).cause).toBeUndefined();
  });

  it.each([
    [0.5, { reportedCost: 0.5 }],
    [0, { reportedCost: 0 }],
    [-1, {}],
    [Number.NaN, {}],
    [Number.POSITIVE_INFINITY, {}],
    [undefined, {}],
  ])('keeps a reported cost of %s only when it is finite and not negative', async (cost, kept) => {
    const { binding } = bind({});
    const counts = { prompt: 1, completion: 2, total: 3 };
    const error: unknown = await binding
      .call(undefined, async () => {
        throw new ProviderStopError({
          provider: 'example',
          stop: 'content-filter',
          rawStop: undefined,
          usage: { ...counts, ...(cost === undefined ? {} : { reportedCost: cost }) },
          toolCallCount: 0,
        });
      })
      .catch((thrown: unknown) => thrown);

    expect((error as ProviderStopError).usage).toStrictEqual({ ...counts, ...kept });
  });

  const statusError = (statusCode: number | undefined, message: string) =>
    new ProviderError({ provider: 'example', cause: undefined, statusCode, message });
  it.each([
    ['auth', statusError(401, 'no')],
    ['rate-limit', statusError(429, 'slow down')],
    ['server-error', statusError(503, 'busy')],
    ['overflow', statusError(400, 'context_length_exceeded: canary-vendor-text')],
    [
      'sampling-parameter-unsupported',
      statusError(400, '`temperature` is deprecated for this model. canary-vendor-text'),
    ],
    ['network', statusError(undefined, 'fetch failed: canary-vendor-text')],
    ['unknown', statusError(400, 'canary-vendor-text')],
  ] as const)('classifies a bound %s failure as the unbound one', async (expected, original) => {
    const { binding } = bind({});
    const bound = await rejectionOf(
      binding.call(undefined, async () => {
        throw original;
      }),
    );

    expect(bound).toBeInstanceOf(ModelConnectionError);
    expect(classifyProviderError(original)).toBe(expected);
    expect(classifyProviderError(bound)).toBe(expected);
    expect(String(bound)).not.toContain('canary-vendor-text');
  });

  it('takes no classification from an error it did not create', () => {
    const forged = Object.assign(statusError(401, 'no'), { classification: 'overflow' });

    expect(classifyProviderError(forged)).toBe('auth');
  });

  it('rebuilds unreadable tool arguments without them', async () => {
    const { binding } = bind({});
    const error: unknown = await binding
      .call(undefined, async () => {
        throw new ToolCallParseError({
          provider: 'example',
          toolName: 'answer-text',
          toolCallId: 'answer-text',
          rawArguments: 'answer-text',
          cause: new Error('answer-text'),
          usage: { prompt: 1, completion: 2, total: 3 },
        });
      })
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ToolCallParseError);
    const rebuilt = error as ToolCallParseError;
    expect(JSON.stringify([rebuilt.message, Object.entries(rebuilt)])).not.toContain('answer-text');
    expect(rebuilt.cause).toBeUndefined();
    expect(rebuilt.usage).toEqual({ prompt: 1, completion: 2, total: 3 });
  });
});

describe('construction', () => {
  it.each([
    'ftp://api.example',
    'https://user@api.example',
    'https://api.example?key=1',
    'nonsense',
  ])('refuses the endpoint %s', (baseURL) => {
    expect(() => bind({ overrides: { baseURL } })).toThrow(TypeError);
  });

  it('refuses a runtime the provider does not serve', () => {
    expect(() => bind({ overrides: { runtimes: ['local'] } })).toThrow('runtime-not-supported');
  });
});

describe('model options', () => {
  it('refuses an option the connection owns and copies the rest', () => {
    const metadata = { user: 'one' };
    const copy = snapshotConnectionModelOptions({ requestMetadata: metadata }, ['client']);
    metadata.user = 'two';

    expect(copy.requestMetadata).toEqual({ user: 'one' });
    expect(() => snapshotConnectionModelOptions({ client: {} }, ['client'])).toThrow('`client`');
  });

  it('copies the data options and leaves an option with live state the caller’s own', () => {
    let used = 0;
    const contextBudget = {
      get used() {
        return used;
      },
      update: (tokens: number) => (used += tokens),
    };
    const pinned = { role: 'system' };
    const given = {
      providerRoute: { name: 'one' },
      stopSequences: ['stop'],
      pinnedMessages: [pinned],
      contextBudget,
    };
    const copy = snapshotConnectionModelOptions(given, []);
    given.providerRoute.name = 'two';
    given.stopSequences.push('more');
    given.pinnedMessages.push({ role: 'user' });
    copy.contextBudget.update(5);

    expect(copy.providerRoute).toEqual({ name: 'one' });
    expect(copy.stopSequences).toEqual(['stop']);
    expect(copy.pinnedMessages).toEqual([pinned]);
    expect(copy.pinnedMessages[0]).toBe(pinned);
    expect(copy.contextBudget).toBe(contextBudget);
    expect(copy.contextBudget.used).toBe(5);
  });
});
