/**
 * COR-3250: the Responses provider dispatched through one host-authorized connection, with no
 * implicit change of payer. AC1 (endpoint, fresh token, zero requests), AC2 (preserved results and
 * the one-request barrier) and AC3 (no token anywhere, a standalone consumer) are named per block.
 * Every interleaving is a barrier the host itself runs, never a timer.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

import { createTool, createToolbox } from 'armorer';
import { Conversation } from 'conversationalist';
import { VERSION } from 'openai/version';
import { z } from 'zod';

import {
  createMemoryDiscoveryCache,
  createModelDiscovery,
  isProviderFailureCode,
  type AdmissionRequest,
  type DiscoveryAuthority,
  type DiscoveryProviderRequest,
  type DiscoverySnapshot,
  type ModelConnection,
  type ModelDiscoveryProvider,
  type ProviderFailureCode,
} from '@lostgradient/model-connections';
import {
  createFakeClock,
  createFakeFailureRecorder,
} from '@lostgradient/model-connections/testing';
import { createAgent, withStreaming } from '@lostgradient/operative';
import {
  isProviderContractError,
  isToolCallParseError,
  ProviderStopError,
  readBackendDescriptors,
  shouldRetryProviderError,
  ToolCallParseError,
  type AbnormalProviderStop,
  type GenerateResponse,
} from '@lostgradient/operative/provider-kit';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import {
  createOpenAIResponsesConnection,
  OpenAIConnectionError,
  type ConnectionAdmission,
  type ConnectionFailureCode,
  type OpenAIConnectionFailureDetail,
  type OpenAIConnectionStop,
} from '@lostgradient/operative-openai/connection';
import { OpenAIOutputLimitError } from '../src/openai-errors.ts';
import type { OpenAIPlanErrorKind } from '../src/openai-plan.ts';

import {
  context,
  createHost,
  createWorld,
  KEY_BASE_URL,
  KEY_TOKEN,
  PLAN_BASE_URL,
  PLAN_TOKEN,
  streamingContext,
  type Host,
  type World,
} from './connection-host.ts';
import { failureResponse, type ResponsesScript } from './responses-fake.ts';

const USAGE = { prompt: 11, completion: 7, total: 18 };
const CALL = { id: 'call_1', name: 'lookup', arguments: '{"query":"corvid","limit":3}' };

function open(host: Host, world: World, extra: { hostFetch?: World['fetch'] } = {}) {
  return createOpenAIResponsesConnection({
    admission: host.admission,
    connection: host.connection,
    request: host.request,
    fetch: extra.hostFetch ?? world.fetch,
    planBaseURL: PLAN_BASE_URL,
    apiKeyBaseURL: KEY_BASE_URL,
  });
}

/** What a call threw, or the response it returned. */
async function outcome<Value>(call: Promise<Value>): Promise<Value | OpenAIConnectionError> {
  try {
    return await call;
  } catch (error) {
    expect(error).toBeInstanceOf(OpenAIConnectionError);
    return error as OpenAIConnectionError;
  }
}

function failed(result: unknown): OpenAIConnectionError {
  expect(result).toBeInstanceOf(OpenAIConnectionError);
  return result as OpenAIConnectionError;
}

/** Every string an error exposes: message, stack, own fields, cause chain. */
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

let output: string[] = [];
const spies: Array<{ mockRestore(): void }> = [];

beforeEach(() => {
  output = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spies.push(
      spyOn(console, method).mockImplementation((...parameters: unknown[]) => {
        output.push(parameters.map(String).join(' '));
      }),
    );
  }
});

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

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

describe('AC1: the selected payer takes its own endpoint with a fresh token', () => {
  it('sends a plan connection to the plan endpoint, with the token read for each request', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'one' }, { text: 'two' }]);
    world.serve(KEY_BASE_URL, []);
    const host = createHost({ mode: 'plan' });
    const connection = open(host, world);
    const generate = connection.generate({ model: 'gpt-5' });

    await generate(context());
    host.state.token = 'plan-SECRET-refreshed';
    await generate(context());

    expect(world.sent.map((request) => [request.base, request.authorization])).toEqual([
      [PLAN_BASE_URL, `Bearer ${PLAN_TOKEN}`],
      [PLAN_BASE_URL, 'Bearer plan-SECRET-refreshed'],
    ]);
    expect(world.count(KEY_BASE_URL)).toBe(0);
  });

  for (const mode of ['plan', 'api-key'] as const) {
    it(`sends the token the host holds at the send, not the one read when the call was admitted, ${mode}`, async () => {
      const world = createWorld();
      const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
      world.serve(base, [{ text: 'ok' }]);
      const host = createHost({ mode });
      const toolbox = createToolbox([]);
      const original = toolbox.toOpenAIResponsesTools.bind(toolbox);
      // The credential rotates after the call was admitted and before the request is built.
      toolbox.toOpenAIResponsesTools = async () => {
        host.state.token = 'rotated-SECRET-0c4d';
        return original();
      };

      await open(host, world).generate({ model: 'gpt-5' })(context({ toolbox }));

      expect(world.sent.map((request) => request.authorization)).toEqual([
        'Bearer rotated-SECRET-0c4d',
      ]);
      expect(host.reads).toHaveLength(2);
    });
  }

  it('sends an API-key connection to its own endpoint with its key, whole and streamed', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, []);
    world.serve(KEY_BASE_URL, [{ text: 'whole' }, { text: 'streamed' }]);
    const host = createHost({ mode: 'api-key' });
    const connection = open(host, world);

    await connection.generate({ model: 'gpt-4o' })(context());
    await connection.stream({ model: 'gpt-4o' })(streamingContext());

    expect(world.sent.map((request) => [request.base, request.authorization])).toEqual([
      [KEY_BASE_URL, `Bearer ${KEY_TOKEN}`],
      [KEY_BASE_URL, `Bearer ${KEY_TOKEN}`],
    ]);
    expect(world.count(PLAN_BASE_URL)).toBe(0);
  });

  it('reads no key, endpoint, organization or project from the environment', async () => {
    const savedApiKey = process.env['OPENAI_API_KEY'];
    const savedBaseUrl = process.env['OPENAI_BASE_URL'];
    const savedOrganization = process.env['OPENAI_ORG_ID'];
    const savedProject = process.env['OPENAI_PROJECT_ID'];
    process.env['OPENAI_API_KEY'] = 'sk-environment-sentinel';
    process.env['OPENAI_BASE_URL'] = 'https://environment.example.test/v1';
    process.env['OPENAI_ORG_ID'] = 'org-environment-sentinel';
    process.env['OPENAI_PROJECT_ID'] = 'proj-environment-sentinel';
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'ok' }]);
    const host = createHost({ mode: 'api-key' });

    try {
      await open(host, world).generate({ model: 'gpt-4o' })(context());
    } finally {
      if (savedApiKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = savedApiKey;
      if (savedBaseUrl === undefined) delete process.env['OPENAI_BASE_URL'];
      else process.env['OPENAI_BASE_URL'] = savedBaseUrl;
      if (savedOrganization === undefined) delete process.env['OPENAI_ORG_ID'];
      else process.env['OPENAI_ORG_ID'] = savedOrganization;
      if (savedProject === undefined) delete process.env['OPENAI_PROJECT_ID'];
      else process.env['OPENAI_PROJECT_ID'] = savedProject;
    }

    expect(world.sent).toEqual([
      {
        base: KEY_BASE_URL,
        url: `${KEY_BASE_URL}/responses`,
        method: 'POST',
        authorization: `Bearer ${KEY_TOKEN}`,
        organization: null,
        project: null,
      },
    ]);
  });

  it.each(['plan', 'api-key'] as const)(
    'on a %s connection takes no header or log level from the environment',
    async (mode) => {
      const ambient = {
        // Both spellings, so no casing of a custom header wins over the connection's own.
        OPENAI_CUSTOM_HEADERS:
          'OpenAI-Organization: org-ambient\nx-ambient: leaked\naccept: text/ambient\nAccept: text/ambient-two\nUser-Agent: ambient\nuser-agent: ambient-two',
        OPENAI_LOG: 'debug',
        OPENAI_ADMIN_KEY: 'sk-admin-ambient',
        OPENAI_WEBHOOK_SECRET: 'ambient-webhook',
      };
      const restoreEnvironment = setEnvironment(ambient);
      const spies = (['debug', 'log', 'info', 'warn', 'error', 'trace'] as const).map((method) =>
        spyOn(console, method).mockImplementation(() => {}),
      );
      const world = createWorld();
      const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
      world.serve(base, [{ text: 'ok' }]);
      const sent: Record<string, string>[] = [];
      let written = '';
      try {
        const connection = open(createHost({ mode }), world, {
          hostFetch: (url, init) => {
            sent.push(Object.fromEntries(new Headers(init?.headers)));
            return world.fetch(url, init);
          },
        });
        await connection.stream({ model: 'gpt-4o' })(streamingContext());
      } finally {
        written = Bun.inspect(spies.flatMap((spy) => spy.mock.calls));
        for (const spy of spies) spy.mockRestore();
        restoreEnvironment();
      }

      expect(sent).toEqual([
        {
          accept: 'application/json',
          authorization: `Bearer ${mode === 'plan' ? PLAN_TOKEN : KEY_TOKEN}`,
          'content-type': 'application/json',
          'user-agent': `OpenAI/JS ${VERSION}`,
        },
      ]);
      expect(written).toBe('[]');
    },
  );

  it('sends nothing for mixed credentials: a plan billed to a key, a key billed to a plan, or no inference purpose', () => {
    const world = createWorld();
    const host = createHost({ mode: 'plan' });
    const attempts = [
      { ...host.connection, billing: 'api-key' },
      { ...host.connection, auth: 'api-key', billing: 'plan' },
      { ...host.connection, auth: 'workload-identity', billing: 'platform' },
      { ...host.connection, purpose: 'agent-harness' },
    ];
    for (const connection of attempts) {
      expect(() =>
        createOpenAIResponsesConnection({
          admission: host.admission,
          connection,
          request: host.request,
          fetch: world.fetch,
        }),
      ).toThrow(TypeError);
    }
    expect(world.sent).toEqual([]);
    expect(host.reads).toEqual([]);
  });

  it('rejects a base URL that is not http or https, and a missing fetch, at construction', () => {
    const world = createWorld();
    const host = createHost({ mode: 'plan' });
    const base = {
      admission: host.admission,
      connection: host.connection,
      request: host.request,
      fetch: world.fetch,
    };
    for (const planBaseURL of ['not a url', 'file:///etc/passwd', 'ftp://example.test/v1', '']) {
      expect(() => createOpenAIResponsesConnection({ ...base, planBaseURL })).toThrow(TypeError);
    }
    expect(() => createOpenAIResponsesConnection({ ...base, fetch: undefined as never })).toThrow(
      TypeError,
    );
  });

  const refusals: ReadonlyArray<
    readonly [name: string, reason: string, arrange: (host: Host) => void]
  > = [
    [
      'a request that claims the other mode',
      'claim-mismatch',
      (host) => {
        (host.request as { mode: string }).mode =
          host.connection.auth === 'plan' ? 'api-key' : 'plan';
      },
    ],
    [
      'a deployment that is not the connection audience',
      'audience-mismatch',
      (host) => {
        (host.request as { deployment: string }).deployment = 'another-deployment';
      },
    ],
    [
      'a signed-out account (the host holds no evidence)',
      'missing-evidence',
      (host) => {
        host.state.known = false;
      },
    ],
    [
      'a principal who is no longer a member',
      'not-a-member',
      (host) => {
        host.state.member = false;
      },
    ],
    [
      'a deployment environment the host does not confirm',
      'environment-mismatch',
      (host) => {
        host.state.environment = 'saas';
      },
    ],
    [
      'a deployment the provider does not allow',
      'deployment-not-supported',
      (host) => {
        host.state.capabilityDeployments = ['saas'];
      },
    ],
    [
      'a credential the host no longer holds',
      'credential-unavailable',
      (host) => {
        host.state.token = null;
      },
    ],
  ];
  for (const [name, reason, arrange] of refusals) {
    for (const mode of ['plan', 'api-key'] as const) {
      it(`sends no request for ${name}, ${mode}`, async () => {
        const world = createWorld();
        world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
        world.serve(KEY_BASE_URL, [{ text: 'never' }]);
        const host = createHost({ mode });
        // The connection snapshots its inputs at creation, so arrange the request first.
        const mutable = { ...host.request };
        const arranged = { ...host, request: mutable } as Host;
        arrange(arranged);
        const connection = createOpenAIResponsesConnection({
          admission: host.admission,
          connection: host.connection,
          request: mutable,
          fetch: world.fetch,
          planBaseURL: PLAN_BASE_URL,
          apiKeyBaseURL: KEY_BASE_URL,
        });

        const result = failed(await outcome(connection.generate({ model: 'gpt-5' })(context())));

        expect(result.reason).toBe(reason);
        expect(world.sent).toEqual([]);
      });
    }
  }

  it('sends no request for a stale revision of the descriptor', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    const connection = createOpenAIResponsesConnection({
      admission: host.admission,
      connection: { ...host.connection, revision: host.connection.revision - 1 },
      request: host.request,
      fetch: world.fetch,
      planBaseURL: PLAN_BASE_URL,
    });

    const result = failed(await outcome(connection.generate({ model: 'gpt-5' })(context())));

    expect(result.reason).toBe('stale-revision');
    expect(world.sent).toEqual([]);
    expect(host.reads).toEqual([]);
  });

  it('sends no request when the host revokes between the admission and the send', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    const toolbox = createToolbox([]);
    const original = toolbox.toOpenAIResponsesTools.bind(toolbox);
    // The request builder awaits the toolbox after the call was admitted: the host's state moves there.
    toolbox.toOpenAIResponsesTools = async () => {
      host.state.member = false;
      return original();
    };

    const result = failed(
      await outcome(open(host, world).generate({ model: 'gpt-5' })(context({ toolbox }))),
    );

    expect(world.sent).toEqual([]);
    expect(result.failure).toBe('runtime-unavailable');
    expect(host.failures.reports.map((report) => report.code)).toEqual(['runtime-unavailable']);
  });

  const movedAfterAdmission: ReadonlyArray<
    readonly [name: string, code: ConnectionFailureCode, move: (host: Host) => void]
  > = [
    [
      'the account changed',
      'account-changed',
      (host) => {
        host.state.accountId = 'account-2';
      },
    ],
    [
      'the account signed out',
      'reauthorize',
      (host) => {
        host.state.known = false;
      },
    ],
    [
      'the deployment stopped being confirmed',
      'runtime-unavailable',
      (host) => {
        host.state.environment = 'saas';
      },
    ],
    [
      'the host authority went down',
      'runtime-unavailable',
      (host) => {
        host.state.reachable = false;
      },
    ],
    [
      'the provider stopped allowing the deployment',
      'runtime-unavailable',
      (host) => {
        host.state.capabilityDeployments = ['saas'];
      },
    ],
    [
      'the credential was withdrawn',
      'reauthorize',
      (host) => {
        host.state.token = null;
      },
    ],
    [
      'the host spent the selection',
      'operation-denied',
      (host) => {
        host.failures.block(host.request.principal, host.request.workspace, 1);
      },
    ],
  ];
  for (const [name, code, move] of movedAfterAdmission) {
    it(`sends no request and records ${code} when ${name} between the admission and the send`, async () => {
      const world = createWorld();
      world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
      const host = createHost({ mode: 'plan' });
      const toolbox = createToolbox([]);
      const original = toolbox.toOpenAIResponsesTools.bind(toolbox);
      toolbox.toOpenAIResponsesTools = async () => {
        move(host);
        return original();
      };

      const result = failed(
        await outcome(open(host, world).generate({ model: 'gpt-5' })(context({ toolbox }))),
      );

      expect(world.sent).toEqual([]);
      expect(result.reason).toBe('provider-failure');
      expect(result.failure).toBe(code);
      expect(host.failures.reports.map((report) => report.code)).toEqual([code]);
    });
  }

  it('sends no request when the credential operation, while refreshing, withdraws the deployment', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    // The refresh is the credential operation: after it answers, the host's state has moved.
    host.state.onRead = () => {
      host.state.environment = 'saas';
    };

    const result = failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));

    expect(result.reason).toBe('environment-mismatch');
    expect(world.sent).toEqual([]);
  });

  it('sends no request when the account changes while the credential is read', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    host.state.onRead = () => {
      host.state.accountId = 'account-2';
    };

    const result = failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));

    expect(result.reason).toBe('account-changed');
    expect(world.sent).toEqual([]);
  });

  for (const mode of ['plan', 'api-key'] as const) {
    it(`sends no request for a credential that is blank, from the start or only at the send, ${mode}`, async () => {
      for (const blankAt of ['start', 'send'] as const) {
        const world = createWorld();
        world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
        world.serve(KEY_BASE_URL, [{ text: 'never' }]);
        const host = createHost({ mode, token: blankAt === 'start' ? '   ' : undefined });
        const toolbox = createToolbox([]);
        const original = toolbox.toOpenAIResponsesTools.bind(toolbox);
        toolbox.toOpenAIResponsesTools = async () => {
          if (blankAt === 'send') host.state.token = '   ';
          return original();
        };

        const result = failed(
          await outcome(open(host, world).generate({ model: 'gpt-5' })(context({ toolbox }))),
        );

        expect(world.sent, blankAt).toEqual([]);
        expect(result.failure, blankAt).toBe('reauthorize');
      }
    });
  }

  it('reads the connection and the request once, at creation: later changes by the caller change nothing', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'ok' }]);
    const host = createHost({ mode: 'api-key' });
    const connectionCopy = { ...host.connection };
    const requestCopy = { ...host.request };
    const connection = createOpenAIResponsesConnection({
      admission: host.admission,
      connection: connectionCopy,
      request: requestCopy,
      fetch: world.fetch,
      apiKeyBaseURL: KEY_BASE_URL,
    });
    (connectionCopy as { revision: number }).revision = 99;
    (requestCopy as { deployment: string }).deployment = 'elsewhere';

    const response = await connection.generate({ model: 'gpt-4o' })(context());

    expect(response.content).toBe('ok');
    expect(world.count(KEY_BASE_URL)).toBe(1);
  });

  it("reads a model call's own options once, when it is made", async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'ok' }]);
    const host = createHost({ mode: 'api-key' });
    const requestMetadata = { run: 'a' };
    const options = { model: 'gpt-4o', temperature: 0.2, requestMetadata };
    const generate = open(host, world).generate(options);
    options.temperature = 0.9;
    requestMetadata.run = 'changed';

    await generate(context());

    const body = world.requestsAt(KEY_BASE_URL)[0]?.body;
    expect(body?.['temperature']).toBe(0.2);
    expect(body?.['metadata']).toEqual({ run: 'a' });
  });

  for (const mode of ['plan', 'api-key'] as const) {
    for (const [name, value] of [
      ['apiKey', 'sk-caller-key'],
      ['token', () => 'caller-token'],
      ['baseURL', 'https://caller.example.test/v1'],
      ['client', { responses: { create: () => Promise.reject(new Error('caller client')) } }],
    ] as const) {
      it(`refuses a model call that names ${name}, whole and streamed, ${mode}: nothing is read or sent`, () => {
        const world = createWorld();
        world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
        world.serve(KEY_BASE_URL, [{ text: 'never' }]);
        const host = createHost({ mode });
        const connection = open(host, world);
        const options = { model: 'gpt-5', [name]: value } as never;

        expect(() => connection.generate(options)).toThrow(TypeError);
        expect(() => connection.stream(options)).toThrow(TypeError);
        expect(world.sent).toEqual([]);
        expect(host.reads).toEqual([]);
      });
    }
  }

  it('reads a tool choice object once, when the model call is made', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'ok' }]);
    const host = createHost({ mode: 'api-key' });
    const lookup = createTool({
      name: 'lookup',
      description: 'Looks a thing up',
      input: z.object({ query: z.string() }),
      execute: async () => 'found',
    });
    const other = createTool({
      name: 'other',
      description: 'Does something else',
      input: z.object({}),
      execute: async () => 'done',
    });
    const toolChoice = { tool: 'lookup' };
    const generate = open(host, world).generate({ model: 'gpt-4o', toolChoice });
    toolChoice.tool = 'other';

    await generate(context({ toolbox: createToolbox([lookup, other]) }));

    expect(world.requestsAt(KEY_BASE_URL)[0]?.body['tool_choice']).toEqual({
      type: 'function',
      name: 'lookup',
    });
  });

  it("reads own properties of a model call's options only", async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'ok' }]);
    const host = createHost({ mode: 'api-key' });
    const options = Object.create({ temperature: 0.7 }) as Record<string, unknown>;
    options['model'] = 'gpt-4o';

    await open(host, world).generate(options as never)(context());

    expect(world.requestsAt(KEY_BASE_URL)[0]?.body).not.toHaveProperty('temperature');
  });

  it('asks the host for nothing when the call was cancelled before it began', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    const controller = new AbortController();
    controller.abort();

    const result = failed(
      await outcome(
        open(host, world).generate({ model: 'gpt-5' })(context({ signal: controller.signal })),
      ),
    );

    expect(result.reason).toBe('cancelled');
    expect(host.reads).toEqual([]);
    expect(world.sent).toEqual([]);
    expect(host.failures.reports).toEqual([]);
  });

  it('sends nothing when the call is cancelled while the credential is read', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    const controller = new AbortController();
    // The second read is the per-request admission: the cancel lands inside it.
    let reads = 0;
    host.state.onRead = () => {
      reads += 1;
      if (reads === 2) controller.abort();
    };

    const result = failed(
      await outcome(
        open(host, world).generate({ model: 'gpt-5' })(context({ signal: controller.signal })),
      ),
    );

    expect(result.reason).toBe('cancelled');
    expect(world.sent).toEqual([]);
    expect(host.failures.reports).toEqual([]);
  });
});

describe('AC2: results survive, and a failure never reaches another payer', () => {
  it('keeps tool arguments, the completion, usage and dropped parameters for a plan, whole and streamed', async () => {
    for (const mode of ['whole', 'streamed'] as const) {
      const world = createWorld();
      world.serve(PLAN_BASE_URL, [{ text: 'plan says hi', calls: [CALL], usage: USAGE }]);
      const host = createHost({ mode: 'plan' });
      const connection = open(host, world);
      const options = {
        model: 'gpt-5',
        maximumTokens: 50,
        temperature: 0.2,
        topP: 0.9,
        requestMetadata: { run: 'a' },
      };

      const response: GenerateResponse =
        mode === 'whole'
          ? await connection.generate(options)(context())
          : await connection.stream(options)(streamingContext());

      expect(response.content).toBe('plan says hi');
      expect(response.toolCalls).toEqual([
        { id: 'call_1', name: 'lookup', arguments: { query: 'corvid', limit: 3 } },
      ]);
      expect(response.usage).toEqual(USAGE);
      expect(response.metadata?.['droppedParameters']).toEqual([
        'maximumTokens',
        'requestMetadata',
        'temperature',
        'topP',
      ]);
      expect(response.metadata?.['effectiveModel']).toBe('gpt-5');
    }
  });

  it('keeps the same for an API key: only stop sequences are dropped', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'key says hi', calls: [CALL], usage: USAGE }]);
    const host = createHost({ mode: 'api-key' });

    const response = await open(host, world).generate({
      model: 'gpt-4o',
      stopSequences: ['END'],
      temperature: 0.2,
    })(context());

    expect(response.toolCalls?.[0]?.arguments).toEqual({ query: 'corvid', limit: 3 });
    expect(response.usage).toEqual(USAGE);
    expect(response.metadata?.['droppedParameters']).toEqual(['stopSequences']);
  });

  const modelStops: ReadonlyArray<
    readonly [
      name: string,
      script: ResponsesScript,
      stop: OpenAIConnectionStop,
      detail: Partial<OpenAIConnectionFailureDetail>,
    ]
  > = [
    [
      'an output limit',
      { status: 'incomplete', incompleteReason: 'max_output_tokens', text: 'cut', usage: USAGE },
      'output-limit',
      { responseId: 'resp_test' },
    ],
    [
      'a content filter that cut a tool call',
      { status: 'incomplete', incompleteReason: 'content_filter', calls: [CALL], usage: USAGE },
      'content-filter',
      { toolCallCount: 1 },
    ],
    [
      'a refusal with no answer',
      { refusal: 'refusal-text-from-the-model', usage: USAGE },
      'refusal',
      { toolCallCount: 0 },
    ],
    [
      'tool arguments that are not JSON',
      { calls: [{ id: 'call_1', name: 'lookup', arguments: '{"query": oops-from-the-model}' }] },
      'unparseable-tool-arguments',
      {},
    ],
  ];
  for (const [name, script, stop, detail] of modelStops) {
    for (const mode of ['plan', 'api-key'] as const) {
      for (const shape of ['whole', 'streamed'] as const) {
        it(`reports ${name} as the model's own ending, not a payer failure, so the selection stands, ${mode} ${shape}`, async () => {
          const world = createWorld();
          const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
          world.serve(base, [script, { text: 'next' }]);
          const host = createHost({ mode });
          const connection = open(host, world);
          const call = () =>
            shape === 'whole'
              ? connection.generate({ model: 'gpt-5' })(context())
              : connection.stream({ model: 'gpt-5' })(streamingContext());

          const error = await rejectionOf(call());
          const next = await call();

          // The provider's own error, so the loop's guards still recognize it.
          expect(error).not.toBeInstanceOf(OpenAIConnectionError);
          expect(
            stop === 'unparseable-tool-arguments'
              ? isToolCallParseError(error)
              : isProviderContractError(error),
          ).toBe(true);
          if (stop === 'content-filter' || stop === 'refusal') {
            expect(error).toMatchObject({ stop, toolCallCount: detail.toolCallCount });
          }
          expect(error).toMatchObject({ usage: script.usage });
          expect(shouldRetryProviderError(error)).toBe(false);
          expect(host.failures.reports).toEqual([]);
          expect(next.content).toBe('next');
          expect(world.count(base)).toBe(2);
          expect(world.count(mode === 'plan' ? KEY_BASE_URL : PLAN_BASE_URL)).toBe(0);
        });
      }
    }
  }

  it('records a response the provider could not trust as an uncertain completion and spends the selection', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ status: 'cancelled' }, { text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    const connection = open(host, world);

    const result = failed(await outcome(connection.generate({ model: 'gpt-5' })(context())));
    const next = failed(await outcome(connection.generate({ model: 'gpt-5' })(context())));

    expect(result.failure).toBe('uncertain-completion');
    expect(result.detail.stop).toBe('unrecognized');
    expect(next.reason).toBe('selection-blocked');
    expect(world.count(PLAN_BASE_URL)).toBe(1);
  });

  it('answers a plan usage limit with one request, a recorded quota failure and no other endpoint', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      () =>
        failureResponse(
          429,
          { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Out.' } },
          { 'x-request-id': 'req-quota-1' },
        ),
      { text: 'never' },
    ]);
    world.serve(KEY_BASE_URL, [{ text: 'never' }]);
    const plan = createHost({ mode: 'plan' });

    const result = failed(await outcome(open(plan, world).generate({ model: 'gpt-5' })(context())));

    expect(result.reason).toBe('provider-failure');
    expect(result.failure).toBe('quota-exhausted');
    expect(result.detail).toMatchObject({
      kind: 'usage-limit',
      statusCode: 429,
      requestId: 'req-quota-1',
    });
    expect(shouldRetryProviderError(result)).toBe(false);
    expect(world.count(PLAN_BASE_URL)).toBe(1);
    expect(world.count(KEY_BASE_URL)).toBe(0);
    expect(plan.failures.reports.map((report) => report.code)).toEqual(['quota-exhausted']);

    // The spent selection is refused before any credential read: no retry on the plan, no
    // fallback to the key, whichever connection asks next in the same scope.
    plan.reads.length = 0;
    const again = failed(await outcome(open(plan, world).generate({ model: 'gpt-5' })(context())));
    expect(again.reason).toBe('selection-blocked');
    expect(plan.reads).toEqual([]);
    expect(world.count(PLAN_BASE_URL)).toBe(1);
    expect(world.count(KEY_BASE_URL)).toBe(0);
  });

  it('answers an API-key rate limit once: the SDK never resends it', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [
      () => failureResponse(429, { error: { message: 'Slow down.' } }),
      { text: 'never' },
      { text: 'never' },
    ]);
    const host = createHost({ mode: 'api-key' });

    const result = failed(
      await outcome(open(host, world).generate({ model: 'gpt-4o' })(context())),
    );

    expect(result.failure).toBe('quota-exhausted');
    expect(result.detail.statusCode).toBe(429);
    expect(world.count(KEY_BASE_URL)).toBe(1);
  });

  it('answers a server error once, as transient, and sends nothing to the plan', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    world.serve(KEY_BASE_URL, [
      () => failureResponse(503, { error: { message: 'Busy.' } }),
      { text: 'never' },
    ]);
    const host = createHost({ mode: 'api-key' });

    const result = failed(
      await outcome(open(host, world).generate({ model: 'gpt-4o' })(context())),
    );

    expect(result.failure).toBe('transient');
    expect(world.count(KEY_BASE_URL)).toBe(1);
    expect(world.count(PLAN_BASE_URL)).toBe(0);
  });

  it('returns a stream the caller cancelled as what arrived, with one request and no failure recorded', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'partial answer here' }]);
    const host = createHost({ mode: 'plan' });
    const controller = new AbortController();

    const response = await open(host, world).stream({ model: 'gpt-5' })(
      streamingContext(
        { signal: controller.signal },
        // The first delta is the barrier: the caller cancels exactly there.
        { update: () => controller.abort() },
      ),
    );

    expect(response.content.length).toBeGreaterThan(0);
    expect(response.content.length).toBeLessThan('partial answer here'.length);
    expect(world.count(PLAN_BASE_URL)).toBe(1);
    expect(host.failures.reports).toEqual([]);
  });

  it('reports a whole call cancelled in flight as cancelled, with one request and no failure recorded', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'api-key' });
    const controller = new AbortController();
    const arrived = Promise.withResolvers<void>();
    world.intercept((_url, init) => {
      arrived.resolve();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    });

    const running = outcome(
      open(host, world).generate({ model: 'gpt-4o' })(context({ signal: controller.signal })),
    );
    await arrived.promise;
    controller.abort();
    const result = failed(await running);

    expect(result.reason).toBe('cancelled');
    expect(world.count(KEY_BASE_URL)).toBe(1);
    expect(host.failures.reports).toEqual([]);
  });

  it('fails a stream cut before its end as an uncertain completion, and sends no second request', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'half', omitTerminal: true }, { text: 'never' }]);
    world.serve(KEY_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan' });
    const connection = open(host, world);

    const result = failed(await outcome(connection.stream({ model: 'gpt-5' })(streamingContext())));
    const next = failed(await outcome(connection.stream({ model: 'gpt-5' })(streamingContext())));

    expect(result.failure).toBe('uncertain-completion');
    expect(next.reason).toBe('selection-blocked');
    expect(world.count(PLAN_BASE_URL)).toBe(1);
    expect(world.count(KEY_BASE_URL)).toBe(0);
  });

  it('fails a lost acknowledgment as an uncertain completion, and sends no second request', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [{ text: 'never' }]);
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'api-key' });
    // The request leaves; the answer never comes back.
    world.intercept(async () => {
      throw new TypeError('connection reset');
    });

    const result = failed(
      await outcome(open(host, world).generate({ model: 'gpt-4o' })(context())),
    );
    world.intercept(undefined);
    const next = failed(await outcome(open(host, world).generate({ model: 'gpt-4o' })(context())));

    expect(result.failure).toBe('uncertain-completion');
    expect(next.reason).toBe('selection-blocked');
    expect(world.count(KEY_BASE_URL)).toBe(1);
    expect(world.count(PLAN_BASE_URL)).toBe(0);
  });

  const planFailures: ReadonlyArray<
    readonly [
      status: number,
      vendorCode: string | undefined,
      kind: OpenAIPlanErrorKind,
      code: ConnectionFailureCode,
    ]
  > = [
    [401, undefined, 'unauthorized', 'reauthorize'],
    [403, undefined, 'forbidden', 'reauthorize'],
    [503, undefined, 'unavailable', 'transient'],
    [403, 'subscription_sharing_user_not_eligible', 'not-eligible', 'operation-denied'],
    [429, 'subscription_sharing_usage_limit_exceeded', 'usage-limit', 'quota-exhausted'],
    [503, 'subscription_sharing_usage_unavailable', 'usage-unavailable', 'transient'],
    [
      400,
      'subscription_sharing_unsupported_capability',
      'unsupported-capability',
      'operation-denied',
    ],
    [400, 'subscription_sharing_route_not_supported', 'route-not-supported', 'operation-denied'],
    [400, 'subscription_sharing_invalid_user', 'invalid-user', 'operation-denied'],
    [503, 'subscription_sharing_user_unavailable', 'user-unavailable', 'transient'],
    [403, 'chatpass_v2_scope_not_authorized', 'scope-not-authorized', 'reauthorize'],
    [
      403,
      'chatpass_v2_invalid_authorization_context',
      'invalid-authorization-context',
      'reauthorize',
    ],
  ];
  for (const [status, vendorCode, kind, code] of planFailures) {
    it(`records a plan failure of kind ${kind} as ${code}, with one request`, async () => {
      const world = createWorld();
      world.serve(PLAN_BASE_URL, [
        () =>
          failureResponse(
            status,
            vendorCode === undefined
              ? { error: { message: 'No.' } }
              : { error: { code: vendorCode, message: 'No.' } },
          ),
        { text: 'never' },
      ]);
      const host = createHost({ mode: 'plan' });

      const result = failed(
        await outcome(open(host, world).generate({ model: 'gpt-5' })(context())),
      );

      expect(result.detail.kind).toBe(kind);
      expect(result.failure).toBe(code);
      expect(world.count(PLAN_BASE_URL)).toBe(1);
    });
  }

  it('refuses a plan token the host returned blank, as reauthorize, with no request', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
    const host = createHost({ mode: 'plan', token: '   ' });

    const result = failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));

    expect(result.detail.kind).toBe('token-unavailable');
    expect(result.failure).toBe('reauthorize');
    expect(world.sent).toEqual([]);
  });

  for (const mode of ['plan', 'api-key'] as const) {
    it(`records a rejected credential as reauthorize, and only stable codes, ${mode}`, async () => {
      const world = createWorld();
      const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
      world.serve(base, [() => failureResponse(401, { error: { message: 'No.' } })]);
      const host = createHost({ mode });

      const result = failed(
        await outcome(open(host, world).generate({ model: 'gpt-5' })(context())),
      );

      expect(result.failure).toBe('reauthorize');
      expect(world.count(base)).toBe(1);
      for (const report of host.failures.reports)
        expect(isProviderFailureCode(report.code)).toBe(true);
    });
  }

  it('keeps two connections that name one model apart: each takes its own payer, and a failure of one sends nothing to the other', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'from the plan' }, { text: 'never' }]);
    world.serve(KEY_BASE_URL, [{ text: 'from the key' }, { text: 'never' }]);
    const plan = createHost({ mode: 'plan', principal: 'user-1' });
    const key = createHost({ mode: 'api-key', principal: 'user-2' });
    const viaPlan = open(plan, world).generate({ model: 'gpt-5' });
    const viaKey = open(key, world).generate({ model: 'gpt-5' });

    const fromPlan = await viaPlan(context());
    const fromKey = await viaKey(context());
    expect(fromPlan.content).toBe('from the plan');
    expect(fromKey.content).toBe('from the key');
    expect(world.sent.map((request) => [request.base, request.authorization])).toEqual([
      [PLAN_BASE_URL, `Bearer ${PLAN_TOKEN}`],
      [KEY_BASE_URL, `Bearer ${KEY_TOKEN}`],
    ]);

    // The plan stops answering: its next call fails, and the key's endpoint sees nothing of it.
    world.intercept(async () => {
      throw new TypeError('connection reset');
    });
    const lost = failed(await outcome(viaPlan(context())));
    expect(lost.failure).toBe('uncertain-completion');
    expect(world.sent.filter((request) => request.base === KEY_BASE_URL)).toHaveLength(1);
  });
});

describe('AC3: no token leaves the host, and the entry stands alone', () => {
  it('keeps every token out of errors, failure records, metadata, logs and the console', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      () =>
        failureResponse(
          400,
          {
            error: {
              code: 'subscription_sharing_unsupported_capability',
              message: `rejected Bearer ${PLAN_TOKEN}`,
              param: `temperature-${PLAN_TOKEN}`,
            },
          },
          { 'x-request-id': `req-${PLAN_TOKEN}` },
        ),
      { text: 'ok' },
    ]);
    const host = createHost({ mode: 'plan' });
    const connection = open(host, world);

    const result = failed(await outcome(connection.generate({ model: 'gpt-5' })(context())));
    const everything = [
      serialize(result),
      JSON.stringify(result.detail),
      JSON.stringify(host.failures.reports),
      output.join('\n'),
    ].join('\n');

    expect(everything).not.toContain(PLAN_TOKEN);
    expect(everything).not.toContain('SECRET');
    expect(result.detail.kind).toBe('unsupported-capability');
    expect(result.cause).toBeUndefined();
    expect(result.message).toBe(
      '[provider:openai] the connection call ended: provider-failure (operation-denied)',
    );
  });

  it('keeps only plain identifiers of a failure the endpoint explained, never its free text', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      () =>
        failureResponse(400, {
          error: {
            code: 'subscription_sharing_unsupported_capability',
            message: 'a long explanation',
            param: 'a parameter with spaces, quotes " and a sentence.',
          },
        }),
    ]);
    const host = createHost({ mode: 'plan' });

    const result = failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));

    expect(result.detail).toEqual({
      kind: 'unsupported-capability',
      statusCode: 400,
      vendorCode: 'subscription_sharing_unsupported_capability',
    });
  });

  it('keeps the billed usage of a failure inside a stream, and drops usage that is not whole numbers', async () => {
    const failedStream = (usage: Record<string, unknown>) => ({
      rawEvents: [
        {
          event: 'response.failed',
          data: {
            type: 'response.failed',
            response: {
              id: 'resp_failed',
              status: 'failed',
              error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Out.' },
              usage,
            },
          },
        },
      ],
    });
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      failedStream({ input_tokens: 5, output_tokens: 2, total_tokens: 7 }),
      failedStream({ input_tokens: PLAN_TOKEN, output_tokens: 2, total_tokens: 7 }),
    ]);
    const first = createHost({ mode: 'plan', principal: 'user-1' });
    const second = createHost({ mode: 'plan', principal: 'user-2' });

    const kept = failed(await outcome(open(first, world).generate({ model: 'gpt-5' })(context())));
    const dropped = failed(
      await outcome(open(second, world).generate({ model: 'gpt-5' })(context())),
    );

    expect(kept.failure).toBe('quota-exhausted');
    expect(kept.detail.usage).toEqual({ prompt: 5, completion: 2, total: 7 });
    expect(dropped.detail.usage).toBeUndefined();
    expect(serialize(dropped)).not.toContain(PLAN_TOKEN);
  });

  it('keeps which counts of a failed stream the endpoint did not state', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      {
        rawEvents: [
          {
            event: 'response.failed',
            data: {
              type: 'response.failed',
              response: {
                id: 'resp_failed',
                status: 'failed',
                error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Out.' },
                usage: { input_tokens: 5 },
              },
            },
          },
        ],
      },
    ]);
    const host = createHost({ mode: 'plan', principal: 'user-1' });

    const error = failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));

    expect(error.detail.usage).toMatchObject({ prompt: 5, unstated: ['completion', 'total'] });
  });

  it('keeps the token out of a success, and out of the metadata the provider returns', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'fine', usage: USAGE }]);
    const host = createHost({ mode: 'plan' });

    const response = await open(host, world).generate({ model: 'gpt-5' })(context());

    expect(JSON.stringify(response)).not.toContain(PLAN_TOKEN);
    expect(output.join('\n')).not.toContain(PLAN_TOKEN);
  });

  it("keeps the other payer's token out of every request it did not own", async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [{ text: 'a' }]);
    world.serve(KEY_BASE_URL, [{ text: 'b' }]);
    const plan = createHost({ mode: 'plan', principal: 'user-1' });
    const key = createHost({ mode: 'api-key', principal: 'user-2' });

    await open(plan, world).generate({ model: 'gpt-5' })(context());
    await open(key, world).generate({ model: 'gpt-5' })(context());

    expect(
      world.sent.filter((request) => request.base === PLAN_BASE_URL).map((r) => r.authorization),
    ).not.toContain(`Bearer ${KEY_TOKEN}`);
    expect(
      world.sent.filter((request) => request.base === KEY_BASE_URL).map((r) => r.authorization),
    ).not.toContain(`Bearer ${PLAN_TOKEN}`);
  });

  it('imports no application, engine or model-connections module, and is reached by its package specifier', async () => {
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    const seen = new Set<string>();
    const externals = new Set<string>();
    const queue = [new URL('../src/connection.ts', import.meta.url).href];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = await Bun.file(new URL(file)).text();
      for (const { path } of transpiler.scanImports(source)) {
        if (path.startsWith('.')) queue.push(new URL(path, file).href);
        else externals.add(path);
      }
    }
    expect(seen.size).toBeGreaterThan(3);
    for (const name of externals) {
      expect(name, name).toMatch(
        /^(openai(\/version)?|armorer|conversationalist|@lostgradient\/operative(\/provider-kit)?)$/,
      );
    }
    const entry: Record<string, unknown> =
      await import('@lostgradient/operative-openai/connection');
    expect(typeof entry['createOpenAIResponsesConnection']).toBe('function');
  });

  it('satisfies the model-connections ports the host wires it to', () => {
    // Compile-time: the real admission and discovery port are what this entry's structural ports accept.
    const world = createWorld();
    const host = createHost({ mode: 'plan' });
    // The failure codes are the same set, in both directions.
    const sameCodes: ConnectionFailureCode extends ProviderFailureCode
      ? ProviderFailureCode extends ConnectionFailureCode
        ? true
        : never
      : never = true;
    expect(sameCodes).toBe(true);
    const admission: ConnectionAdmission<ModelConnection, AdmissionRequest> = host.admission;
    expect(typeof admission.dispatch).toBe('function');
    const provider: ModelDiscoveryProvider = open(host, world).discoveryProvider();
    expect(typeof provider.discover).toBe('function');
  });
});

/** A toolbox whose request builder runs `move` once the call was admitted, before any request. */
function movingToolbox(move: () => void) {
  const toolbox = createToolbox([]);
  const original = toolbox.toOpenAIResponsesTools.bind(toolbox);
  toolbox.toOpenAIResponsesTools = async () => {
    move();
    return original();
  };
  return toolbox;
}

/** A plan and an API key of one scope, sharing the host's failure record, both endpoints known. */
function createPair() {
  const world = createWorld();
  const failures = createFakeFailureRecorder();
  const plan = createHost({ mode: 'plan', failures });
  const key = createHost({ mode: 'api-key', failures });
  return { world, plan, key };
}

describe('AC2: a failure of one payer never sends a request to the other', () => {
  type Side = 'plan' | 'api-key';
  const baseOf = (side: Side) => (side === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL);
  const otherOf = (side: Side): Side => (side === 'plan' ? 'api-key' : 'plan');

  interface Scenario {
    readonly name: string;
    /** The failure the host's record holds afterwards, or none for a call the caller cancelled. */
    readonly recorded: ConnectionFailureCode | undefined;
    /** How many requests the failing endpoint received. */
    readonly requests: number;
    run(side: Side, pair: ReturnType<typeof createPair>): Promise<OpenAIConnectionError>;
  }

  const scenarios: readonly Scenario[] = [
    {
      name: 'quota exhaustion',
      recorded: 'quota-exhausted',
      requests: 1,
      async run(side, { world, plan, key }) {
        world.serve(baseOf(side), [
          () =>
            failureResponse(
              429,
              side === 'plan'
                ? { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Out.' } }
                : { error: { message: 'Slow down.' } },
            ),
          { text: 'never' },
        ]);
        const host = side === 'plan' ? plan : key;
        return failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));
      },
    },
    {
      name: 'a cancellation in flight',
      recorded: undefined,
      requests: 1,
      async run(side, { world, plan, key }) {
        world.serve(baseOf(side), [{ text: 'never' }]);
        const host = side === 'plan' ? plan : key;
        const controller = new AbortController();
        const arrived = Promise.withResolvers<void>();
        world.intercept((_url, init) => {
          arrived.resolve();
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        });
        const running = outcome(
          open(host, world).generate({ model: 'gpt-5' })(context({ signal: controller.signal })),
        );
        await arrived.promise;
        controller.abort();
        return failed(await running);
      },
    },
    {
      name: 'a stale refresh that withdraws the deployment while the request is admitted',
      recorded: 'runtime-unavailable',
      requests: 0,
      async run(side, { world, plan, key }) {
        world.serve(baseOf(side), [{ text: 'never' }]);
        const host = side === 'plan' ? plan : key;
        // The second read is the request's own admission: the refresh lands there.
        host.state.onRead = () => {
          if (host.reads.length === 2) host.state.environment = 'saas';
        };
        return failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));
      },
    },
    {
      name: 'a partial stream',
      recorded: 'uncertain-completion',
      requests: 1,
      async run(side, { world, plan, key }) {
        world.serve(baseOf(side), [{ text: 'half', omitTerminal: true }, { text: 'never' }]);
        const host = side === 'plan' ? plan : key;
        return failed(
          await outcome(open(host, world).stream({ model: 'gpt-5' })(streamingContext())),
        );
      },
    },
    {
      name: 'a lost acknowledgment',
      recorded: 'uncertain-completion',
      requests: 1,
      async run(side, { world, plan, key }) {
        world.serve(baseOf(side), [{ text: 'never' }]);
        const host = side === 'plan' ? plan : key;
        world.intercept(async () => {
          throw new TypeError('connection reset');
        });
        return failed(await outcome(open(host, world).generate({ model: 'gpt-5' })(context())));
      },
    },
  ];

  for (const scenario of scenarios) {
    for (const side of ['plan', 'api-key'] as const) {
      it(`after ${scenario.name} on the ${side}, the ${otherOf(side)} endpoint is sent nothing`, async () => {
        const pair = createPair();
        const { world } = pair;
        // Both endpoints answer and both record: a stray request to either would be counted.
        const other = otherOf(side);
        world.serve(baseOf(other), [{ text: 'never' }, { text: 'never' }]);

        const result = await scenario.run(side, pair);

        expect(world.count(baseOf(side))).toBe(scenario.requests);
        expect(world.count(baseOf(other))).toBe(0);
        expect(pair.plan.failures.reports.map((report) => report.code)).toEqual(
          scenario.recorded === undefined ? [] : [scenario.recorded],
        );
        if (scenario.recorded === undefined) {
          expect(result.reason).toBe('cancelled');
          return;
        }
        expect(result.failure).toBe(scenario.recorded);
        // The other connection of the scope asks next, as a fallback would: the host's record
        // spent the selection, so it is refused before its credential is read or a request built.
        world.intercept(undefined);
        const { plan, key } = pair;
        const fallback = other === 'plan' ? plan : key;
        const refused = failed(
          await outcome(open(fallback, world).generate({ model: 'gpt-5' })(context())),
        );
        expect(refused.reason).toBe('selection-blocked');
        expect(fallback.reads).toEqual([]);
        expect(world.count(baseOf(other))).toBe(0);
        expect(world.count(baseOf(side))).toBe(scenario.requests);
      });
    }
  }
});

describe('AC2: the loop does not retry a model-side ending against the same payer', () => {
  const endings: ReadonlyArray<readonly [string, ResponsesScript]> = [
    ['an output limit', { status: 'incomplete', incompleteReason: 'max_output_tokens', text: 'x' }],
    ['a content filter', { status: 'incomplete', incompleteReason: 'content_filter' }],
    ['a refusal', { refusal: 'No.' }],
    ['tool arguments that are not JSON', { calls: [{ ...CALL, arguments: '{"query": oops}' }] }],
  ];
  for (const [name, script] of endings) {
    for (const mode of ['plan', 'api-key'] as const) {
      for (const shape of ['whole', 'streamed'] as const) {
        it(`sends one request for ${name} under three attempts, ${mode} ${shape}`, async () => {
          const world = createWorld();
          const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
          world.serve(base, [script, script, script]);
          const host = createHost({ mode });
          const connection = open(host, world);
          const agent = createAgent({
            generate:
              shape === 'whole'
                ? connection.generate({ model: 'gpt-5' })
                : withStreaming(connection.stream({ model: 'gpt-5' })),
            retry: { attempts: 3 },
          });

          const result = await agent.run('Hi').result();

          expect(result.finishReason).toBe('error');
          expect(world.count(base)).toBe(1);
          expect(host.failures.reports).toEqual([]);
        });
      }
    }
  }
});

describe('AC2: where a model-side ending stops and a payer failure begins', () => {
  const stopped = (stop: AbnormalProviderStop) =>
    new ProviderStopError({
      provider: 'openai',
      stop,
      rawStop: 'raw_value',
      usage: { ...USAGE, cacheReadTokens: 4 },
      toolCallCount: 2,
    });

  const modelSide: ReadonlyArray<readonly [string, () => Error]> = [
    [
      'the openai output limit',
      () => new OpenAIOutputLimitError({ usage: USAGE, responseId: 'resp_1', toolCallCount: 0 }),
    ],
    ['the shared output limit', () => stopped('output-limit')],
    ['a content filter', () => stopped('content-filter')],
    ['a refusal', () => stopped('refusal')],
    [
      'tool arguments that do not parse',
      () =>
        new ToolCallParseError({
          provider: 'openai',
          toolName: 'lookup',
          toolCallId: 'call_1',
          rawArguments: '{',
          cause: new SyntaxError('bad'),
        }),
    ],
  ];
  const payerSide: ReadonlyArray<readonly [AbnormalProviderStop]> = [
    ['paused'],
    ['provider-error'],
    ['no-terminal-signal'],
    ['unrecognized'],
  ];

  function throwOnce(make: () => Error) {
    let thrown: Error | undefined;
    const toolbox = createToolbox([]);
    const original = toolbox.toOpenAIResponsesTools.bind(toolbox);
    toolbox.toOpenAIResponsesTools = async () => {
      if (thrown === undefined) {
        thrown = make();
        throw thrown;
      }
      return original();
    };
    return { toolbox, thrown: () => thrown };
  }

  for (const [name, make] of modelSide) {
    for (const mode of ['plan', 'api-key'] as const) {
      it(`rethrows ${name} as it came, records nothing and admits the next call, ${mode}`, async () => {
        const world = createWorld();
        world.serve(mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL, [{ text: 'next' }]);
        const host = createHost({ mode });
        const { toolbox, thrown } = throwOnce(make);
        const generate = open(host, world).generate({ model: 'gpt-5' });

        const error = await rejectionOf(generate(context({ toolbox })));
        const next = await generate(context({ toolbox }));

        expect(error).toBe(thrown());
        expect(host.failures.reports).toEqual([]);
        expect(next.content).toBe('next');
      });
    }
  }

  for (const [stop] of payerSide) {
    for (const mode of ['plan', 'api-key'] as const) {
      it(`records ${stop} as an uncertain completion and spends the selection, ${mode}`, async () => {
        const world = createWorld();
        world.serve(mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL, [{ text: 'never' }]);
        const host = createHost({ mode });
        const { toolbox } = throwOnce(() => stopped(stop));
        const generate = open(host, world).generate({ model: 'gpt-5' });

        const result = failed(await outcome(generate(context({ toolbox }))));
        const next = failed(await outcome(generate(context({ toolbox }))));

        expect(result.reason).toBe('provider-failure');
        expect(result.failure).toBe('uncertain-completion');
        expect(result.detail).toEqual({
          stop,
          toolCallCount: 2,
          usage: { ...USAGE, cacheReadTokens: 4 },
        });
        expect(host.failures.reports.map((report) => report.code)).toEqual([
          'uncertain-completion',
        ]);
        expect(next.reason).toBe('selection-blocked');
        expect(world.sent).toEqual([]);
      });
    }
  }

  const holdingATokenOf = (host: Host) => host.state.token ?? '';
  const secretCarriers: ReadonlyArray<
    readonly [
      name: string,
      make: (token: string) => Error,
      parses: boolean,
      expected: Record<string, unknown>,
    ]
  > = [
    [
      'its message',
      (token) =>
        new ProviderStopError({
          provider: 'openai',
          stop: 'refusal',
          rawStop: undefined,
          usage: USAGE,
          toolCallCount: 2,
          detail: `The model said: ${token}`,
        }),
      false,
      { stop: 'refusal', toolCallCount: 2 },
    ],
    [
      'a field its message leaves out',
      (token) =>
        new ToolCallParseError({
          provider: 'openai',
          toolName: 'lookup',
          toolCallId: 'call_1',
          rawArguments: `{"key": "${token}"`,
          cause: undefined,
          usage: USAGE,
        }),
      true,
      {},
    ],
    [
      'its cause',
      (token) =>
        Object.assign(
          new OpenAIOutputLimitError({ usage: USAGE, responseId: 'resp_1', toolCallCount: 1 }),
          { cause: new Error(`upstream said ${token}`) },
        ),
      false,
      { blockType: 'tool_call', responseId: 'resp_1' },
    ],
    [
      'its response identifier',
      (token) => new OpenAIOutputLimitError({ usage: USAGE, responseId: token, toolCallCount: 0 }),
      false,
      { blockType: 'text', responseId: undefined },
    ],
  ];
  for (const [name, make, parses, expected] of secretCarriers) {
    it(`rebuilds a model-side ending that holds the token in ${name} as its own class, without the text`, async () => {
      const world = createWorld();
      world.serve(PLAN_BASE_URL, [{ text: 'never' }]);
      const host = createHost({ mode: 'plan' });
      const { toolbox, thrown } = throwOnce(() => make(holdingATokenOf(host)));

      const error = await rejectionOf(
        open(host, world).generate({ model: 'gpt-5' })(context({ toolbox })),
      );

      expect(error).not.toBe(thrown());
      expect(error).not.toBeInstanceOf(OpenAIConnectionError);
      // Still what the loop's retry guards recognize.
      expect(parses ? isToolCallParseError(error) : isProviderContractError(error)).toBe(true);
      expect(error).toMatchObject({ usage: USAGE, ...expected });
      expect(serialize(error)).not.toContain(PLAN_TOKEN);
      expect(serialize(error)).not.toContain('SECRET');
      expect(host.failures.reports).toEqual([]);
    });
  }
});

describe('AC3: a token the endpoint echoes is redacted, whichever read it came from', () => {
  const ROTATED = 'rotated-SECRET-0c4d';

  it('keeps both the token read at admission and the one sent out of the failure detail', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      () =>
        failureResponse(
          400,
          {
            error: {
              code: 'subscription_sharing_unsupported_capability',
              message: 'No.',
              // Plain text that holds the token the request was sent with.
              param: `field-${ROTATED}`,
            },
          },
          // And the token the call was admitted with, before the credential rotated.
          { 'x-request-id': `req-${PLAN_TOKEN}` },
        ),
    ]);
    const host = createHost({ mode: 'plan' });
    // The credential rotates after the call was admitted and before the request is sent.
    const toolbox = movingToolbox(() => {
      host.state.token = ROTATED;
    });

    const result = failed(
      await outcome(open(host, world).generate({ model: 'gpt-5' })(context({ toolbox }))),
    );

    expect(world.sent.map((request) => request.authorization)).toEqual([`Bearer ${ROTATED}`]);
    // What is not secret is kept, so the filter is shown to filter and not to blank everything.
    expect(result.detail).toEqual({
      kind: 'unsupported-capability',
      statusCode: 400,
      vendorCode: 'subscription_sharing_unsupported_capability',
    });
    expect(serialize(result)).not.toContain(ROTATED);
    expect(serialize(result)).not.toContain(PLAN_TOKEN);
  });
});

describe('AC1: the revision, the billing and a refresh move between the admission and the send', () => {
  for (const mode of ['plan', 'api-key'] as const) {
    const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
    const cases: ReadonlyArray<readonly [string, (host: Host) => void]> = [
      [
        'the revision moves',
        (host) => {
          host.state.revision += 1;
        },
      ],
      [
        'the billing moves',
        (host) => {
          host.state.billing = mode === 'plan' ? 'api-key' : 'plan';
        },
      ],
    ];
    for (const [name, move] of cases) {
      it(`sends no request and records operation-denied when ${name}, ${mode}`, async () => {
        const world = createWorld();
        world.serve(base, [{ text: 'never' }]);
        const host = createHost({ mode });
        const toolbox = movingToolbox(() => move(host));

        const result = failed(
          await outcome(open(host, world).generate({ model: 'gpt-5' })(context({ toolbox }))),
        );

        expect(result.reason).toBe('provider-failure');
        expect(result.failure).toBe('operation-denied');
        expect(world.sent).toEqual([]);
        expect(host.failures.reports.map((report) => report.code)).toEqual(['operation-denied']);
        expect(host.reads).toHaveLength(1);
      });
    }

    it(`sends no request when a credential refresh during the request's own admission withdraws the deployment, ${mode}`, async () => {
      const world = createWorld();
      world.serve(base, [{ text: 'never' }]);
      const host = createHost({ mode });
      host.state.onRead = () => {
        if (host.reads.length === 2) host.state.environment = 'saas';
      };

      const result = failed(
        await outcome(open(host, world).generate({ model: 'gpt-5' })(context())),
      );

      expect(host.reads).toHaveLength(2);
      expect(result.failure).toBe('runtime-unavailable');
      expect(world.sent).toEqual([]);
    });
  }
});

describe('AC2: an API key keeps its results, whole and streamed', () => {
  for (const shape of ['whole', 'streamed'] as const) {
    it(`keeps tool arguments, usage, the completion and diagnostics, ${shape}`, async () => {
      const world = createWorld();
      world.serve(KEY_BASE_URL, [
        { text: 'key says hi', calls: [CALL], usage: { ...USAGE, cached: 4 } },
      ]);
      const host = createHost({ mode: 'api-key' });
      const connection = open(host, world);
      const options = { model: 'gpt-4o', stopSequences: ['END'], temperature: 0.2 };

      const response: GenerateResponse =
        shape === 'whole'
          ? await connection.generate(options)(context())
          : await connection.stream(options)(streamingContext());

      expect(response.content).toBe('key says hi');
      expect(response.parts).toEqual([{ type: 'text', text: 'key says hi' }]);
      expect(response.toolCalls).toEqual([
        { id: 'call_1', name: 'lookup', arguments: { query: 'corvid', limit: 3 } },
      ]);
      expect(response.usage).toEqual({ ...USAGE, cacheReadTokens: 4 });
      expect(response.metadata?.['droppedParameters']).toEqual(['stopSequences']);
      expect(response.metadata?.['effectiveModel']).toBe('gpt-4o');
      expect(world.requestsAt(KEY_BASE_URL)[0]?.body['temperature']).toBe(0.2);
      expect(world.requestsAt(KEY_BASE_URL)[0]?.body['stream']).toBe(
        shape === 'streamed' ? true : undefined,
      );
    });
  }
});

describe('AC2: the functions it returns carry what the loop reads from a provider', () => {
  const image = {
    type: 'image',
    mimeType: 'image/png',
    source: { kind: 'inline', data: 'QUJD', encoding: 'base64' },
  } as const;

  for (const mode of ['plan', 'api-key'] as const) {
    for (const shape of ['whole', 'streamed'] as const) {
      it(`runs an image through an agent with no custom estimator, ${mode} ${shape}`, async () => {
        const world = createWorld();
        const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
        world.serve(base, [{ text: 'seen' }]);
        const host = createHost({ mode });
        const connection = open(host, world);
        const model = { model: 'gpt-4o' };
        const conversation = new Conversation();
        conversation.appendUserMessage([image]);
        const agent = createAgent({
          generate:
            shape === 'whole'
              ? connection.generate(model)
              : withStreaming(connection.stream(model)),
        });

        const result = await agent.run({ conversation: conversation.current }).result();

        expect(result.error).toBeUndefined();
        expect(result.content).toBe('seen');
        expect(world.count(base)).toBe(1);
      });
    }

    it(`describes the selected model on the connection's endpoint, whole and streamed, ${mode}`, () => {
      const host = createHost({ mode });
      const connection = open(host, createWorld());

      for (const generate of [
        connection.generate({ model: 'gpt-4o' }),
        connection.stream({ model: 'gpt-4o' }),
      ]) {
        const descriptors = readBackendDescriptors(generate);
        expect(descriptors.map((descriptor) => [descriptor.provider, descriptor.model])).toEqual([
          ['openai-responses', 'gpt-4o'],
        ]);
        expect(descriptors[0]?.endpoint).toBe('responses');
        expect(descriptors[0]?.endpointAmbiguous).toBe(true);
      }
    });

    it(`does not call OpenAI's own endpoint ambiguous, ${mode}`, () => {
      const host = createHost({ mode });
      const connection = createOpenAIResponsesConnection({
        admission: host.admission,
        connection: host.connection,
        request: host.request,
        fetch: createWorld().fetch,
      });

      const descriptors = readBackendDescriptors(connection.generate({ model: 'gpt-4o' }));

      expect(descriptors.map((descriptor) => descriptor.endpointAmbiguous)).toEqual([false]);
    });
  }
});

describe('AC2: a response format is read once, when the model call is made', () => {
  for (const shape of ['whole', 'streamed'] as const) {
    it(`sends the schema the caller gave, however it changes during admission, ${shape}`, async () => {
      const world = createWorld();
      world.serve(KEY_BASE_URL, [{ text: '{}' }]);
      const host = createHost({ mode: 'api-key' });
      const schema = { type: 'object', properties: { answer: { type: 'string' } } };
      const responseFormat = { type: 'json_schema' as const, name: 'answer', schema };
      const connection = open(host, world);
      const options = { model: 'gpt-4o', responseFormat };
      // The admission barrier: the caller edits the format and the nested schema there.
      const toolbox = movingToolbox(() => {
        responseFormat.name = 'changed';
        schema.properties.answer = { type: 'number' };
        (schema as Record<string, unknown>)['required'] = ['changed'];
      });

      await (shape === 'whole'
        ? connection.generate(options)(context({ toolbox }))
        : connection.stream(options)(streamingContext({ toolbox })));

      const sent = world.requestsAt(KEY_BASE_URL)[0]?.body['text'];
      expect(sent).toEqual({
        format: {
          type: 'json_schema',
          name: 'answer',
          schema: { type: 'object', properties: { answer: { type: 'string' } } },
          strict: expect.anything(),
        },
      });
    });
  }
});

describe('AC2: a model-side ending that held a credential is still never retried', () => {
  const holdingTheToken: ReadonlyArray<readonly [string, ResponsesScript]> = [
    ['a refusal', { refusal: `I will not say ${PLAN_TOKEN}` }],
    [
      'tool arguments that do not parse',
      { calls: [{ ...CALL, arguments: `{"key": ${PLAN_TOKEN}}` }] },
    ],
  ];
  for (const [name, script] of holdingTheToken) {
    for (const shape of ['whole', 'streamed'] as const) {
      it(`sends one request for ${name} under two attempts, ${shape}`, async () => {
        const world = createWorld();
        world.serve(PLAN_BASE_URL, [script, script]);
        const host = createHost({ mode: 'plan' });
        const connection = open(host, world);
        const agent = createAgent({
          generate:
            shape === 'whole'
              ? connection.generate({ model: 'gpt-5' })
              : withStreaming(connection.stream({ model: 'gpt-5' })),
          retry: { attempts: 2 },
        });

        const result = await agent.run('Hi').result();

        expect(result.finishReason).toBe('error');
        expect(world.count(PLAN_BASE_URL)).toBe(1);
        expect(host.failures.reports).toEqual([]);
        expect(serialize(result.error)).not.toContain(PLAN_TOKEN);
      });
    }
  }
});

describe('construction takes only a usable admission', () => {
  it('throws a TypeError, with nothing sent, for an admission that is missing or has no dispatch', () => {
    const world = createWorld();
    const host = createHost({ mode: 'plan' });
    for (const admission of [
      undefined,
      null,
      {},
      { admit: host.admission.admit },
      { dispatch: host.admission.dispatch },
    ]) {
      expect(() =>
        createOpenAIResponsesConnection({
          admission: admission as never,
          connection: host.connection,
          request: host.request,
          fetch: world.fetch,
        }),
      ).toThrow(TypeError);
    }
    expect(world.sent).toEqual([]);
  });
});

describe('model discovery bound to the connection', () => {
  function discoveryFor(host: Host, provider: ModelDiscoveryProvider, clock = createFakeClock()) {
    const authority: DiscoveryAuthority = {
      lookup: async () =>
        ({
          memberOfWorkspace: host.state.member,
          grantedOrganizations: [],
          connection: host.connection,
          accountId: host.state.accountId,
          signedIn: host.state.known,
          epoch: 'epoch-1',
          deploymentAvailable: true,
        }) satisfies DiscoverySnapshot,
    };
    return createModelDiscovery({
      authority,
      provider,
      cache: createMemoryDiscoveryCache(),
      clock,
      freshForMilliseconds: 60_000,
      quotaStaleAfterMilliseconds: 60_000,
    });
  }

  const resolution = (host: Host) => ({
    principal: host.request.principal,
    workspace: host.request.workspace,
    operation: 'models.list',
    deployment: host.request.deployment,
  });

  function listing(body: unknown) {
    return () => Response.json(body);
  }

  it("lists a plan's offered models and an API key's models apart, with an unknown quota", async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      {
        rawBody: {
          models: [
            { slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' },
            { slug: 'hidden', visibility: 'hide' },
            { slug: 'gpt-5', visibility: 'list' },
          ],
        },
      },
    ]);
    world.serve(KEY_BASE_URL, [
      { rawBody: { data: [{ id: 'gpt-5' }, { id: 'gpt-4o' }, { object: 'x' }, { id: '' }] } },
    ]);
    const plan = createHost({ mode: 'plan', principal: 'user-1' });
    const key = createHost({ mode: 'api-key', principal: 'user-2' });

    const planCatalog = await discoveryFor(plan, open(plan, world).discoveryProvider()).read(
      plan.connection,
      resolution(plan),
    );
    const keyCatalog = await discoveryFor(key, open(key, world).discoveryProvider()).read(
      key.connection,
      resolution(key),
    );

    expect(planCatalog.ok && planCatalog.catalog.models.map((model) => model.id)).toEqual([
      'gpt-5',
    ]);
    expect(keyCatalog.ok && keyCatalog.catalog.models.map((model) => model.id)).toEqual([
      'gpt-5',
      'gpt-4o',
    ]);
    expect(planCatalog.ok && planCatalog.catalog.quota).toEqual({ state: 'unknown' });
    expect(
      world.sent.map((request) => [request.base, request.method, request.authorization]),
    ).toEqual([
      [PLAN_BASE_URL, 'GET', `Bearer ${PLAN_TOKEN}`],
      [KEY_BASE_URL, 'GET', `Bearer ${KEY_TOKEN}`],
    ]);
  });

  type Payer = 'plan' | 'api-key';
  const malformed: ReadonlyArray<readonly [string, unknown, readonly Payer[]]> = [
    ['no list', {}, ['plan', 'api-key']],
    ['a list that is not an array', { data: 'gpt-5', models: 'gpt-5' }, ['plan', 'api-key']],
    ['a null body', null, ['plan', 'api-key']],
    ['a truncated body', '{"data": [{"id": "gpt-', ['plan', 'api-key']],
    ['an error body served as a success', { error: { message: 'denied' } }, ['plan', 'api-key']],
    [
      "the other payer's list shape, for an API key",
      { models: [{ slug: 'gpt-5', visibility: 'list' }] },
      ['api-key'],
    ],
    ["the other payer's list shape, for a plan", { data: [{ id: 'gpt-5' }] }, ['plan']],
    ['a list whose entries name no model', { data: [{ id: 5 }, {}] }, ['api-key']],
  ];
  for (const [name, body, payers] of malformed) {
    for (const mode of payers) {
      const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
      it(`rejects ${name} as a malformed answer and publishes no model, ${mode}`, async () => {
        const world = createWorld();
        world.serve(base, [
          (): Response => (typeof body === 'string' ? new Response(body) : Response.json(body)),
        ]);
        const host = createHost({ mode });

        const result = await discoveryFor(host, open(host, world).discoveryProvider()).read(
          host.connection,
          resolution(host),
        );

        expect(result.ok).toBe(false);
        expect(!result.ok && result.failure).toBe('malformed-response');
        expect(world.count(base)).toBe(1);
      });
    }
  }

  for (const mode of ['plan', 'api-key'] as const) {
    const base = mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL;
    for (const [name, answer] of [
      [
        'a request that never got an answer',
        (): Promise<Response> => Promise.reject(new TypeError('connection reset')),
      ],
      [
        'a server error',
        (): Promise<Response> => Promise.resolve(new Response('', { status: 503 })),
      ],
    ] as const) {
      it(`reads ${name} as unreachable, not as a malformed answer, ${mode}`, async () => {
        const world = createWorld();
        world.serve(base, [{ text: 'never' }]);
        world.intercept(answer);
        const host = createHost({ mode });

        const result = await discoveryFor(host, open(host, world).discoveryProvider()).read(
          host.connection,
          resolution(host),
        );

        expect(result.ok).toBe(false);
        expect(!result.ok && result.failure).not.toBe('malformed-response');
        expect(world.count(base)).toBe(1);
      });
    }
  }

  it('refuses a read for another revision, billing or scope, sending nothing', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [listing({ data: [{ id: 'gpt-4o' }] })]);
    const host = createHost({ mode: 'api-key' });
    const provider = open(host, world).discoveryProvider();
    const asked = (overrides: Partial<DiscoveryProviderRequest['connection']>, scope = {}) =>
      ({
        connection: { ...host.connection, ...overrides },
        request: { ...resolution(host), ...scope },
        accountId: 'account-1',
      }) satisfies DiscoveryProviderRequest;

    for (const request of [
      asked({ revision: host.connection.revision + 1 }),
      asked({ billing: 'plan' }),
      asked({ auth: 'plan' }),
      asked({ id: 'another-connection' }),
      asked({}, { principal: 'user-9' }),
      asked({}, { workspace: 'workspace-9' }),
      asked({}, { deployment: 'elsewhere' }),
    ]) {
      expect(await rejectionOf(provider.discover(request))).toMatchObject({ code: 'reauthorize' });
    }
    expect(world.sent).toEqual([]);
    expect(host.reads).toEqual([]);
  });

  it('answers signed out, unauthorized and quota failures with their own codes, and sends nothing for the first two', async () => {
    const world = createWorld();
    world.serve(PLAN_BASE_URL, [
      () => failureResponse(429, { error: { code: 'subscription_sharing_usage_limit_exceeded' } }),
    ]);
    const host = createHost({ mode: 'plan' });
    const provider = open(host, world).discoveryProvider();
    const request = {
      connection: host.connection,
      request: resolution(host),
      accountId: 'account-1',
    } satisfies DiscoveryProviderRequest;

    host.state.known = false;
    expect(await rejectionOf(provider.discover(request))).toMatchObject({ code: 'signed-out' });
    host.state.known = true;
    host.state.member = false;
    expect(await rejectionOf(provider.discover(request))).toMatchObject({
      code: 'deployment-unavailable',
    });
    expect(world.sent).toEqual([]);

    host.state.member = true;
    expect(await rejectionOf(provider.discover(request))).toMatchObject({
      code: 'quota-exhausted',
    });
    expect(world.count(PLAN_BASE_URL)).toBe(1);
  });

  it('never exposes a catalog fetched before the host withdrew the connection', async () => {
    const world = createWorld();
    world.serve(KEY_BASE_URL, [listing({ data: [{ id: 'gpt-4o' }] })]);
    const host = createHost({ mode: 'api-key' });
    // The listing request is the barrier: the host revokes as it is answered.
    world.intercept(async (url, init) => {
      host.state.member = false;
      return Response.json(
        { data: [{ id: 'gpt-4o' }] },
        { status: 200, headers: { 'x-url': url, 'x-m': String(init?.method) } },
      );
    });

    const result = await discoveryFor(host, open(host, world).discoveryProvider()).read(
      host.connection,
      resolution(host),
    );

    expect(result.ok).toBe(false);
  });
});
