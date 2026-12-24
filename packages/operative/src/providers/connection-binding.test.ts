import { describe, expect, it } from 'bun:test';

import {
  createModelConnectionBinding,
  ModelConnectionError,
  snapshotConnectionModelOptions,
  type ModelConnectionAdmission,
  type ModelConnectionDescriptor,
  type ModelConnectionRequest,
  type ModelConnectionRules,
} from './connection-binding.ts';
import { ToolCallParseError } from './errors.ts';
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

    await expect(gate.fetch(url)).rejects.toThrow('destination-refused');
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

    await expect(binding.gate(undefined).fetch('https://api.example/v1/chat')).rejects.toThrow(
      reason,
    );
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

    await expect(
      binding.gate(controller.signal).fetch('https://api.example/v1/chat'),
    ).rejects.toThrow('cancelled');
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

  it('copies every object and array, at any depth, and keeps functions and instances', () => {
    const count = () => 1;
    const instance = new Map([['a', 1]]);
    const given = {
      providerRoute: { name: 'one' },
      stopSequences: ['stop'],
      nested: { list: [{ name: 'one' }], count },
      instance,
    };
    const copy = snapshotConnectionModelOptions(given, []);
    given.providerRoute.name = 'two';
    given.stopSequences.push('more');
    given.nested.list[0]!.name = 'two';

    expect(copy.providerRoute).toEqual({ name: 'one' });
    expect(copy.stopSequences).toEqual(['stop']);
    expect(copy.nested.list).toEqual([{ name: 'one' }]);
    expect(copy.nested.count).toBe(count);
    expect(copy.instance).toBe(instance);
  });
});
