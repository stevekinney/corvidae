/** Every row of the failure table, the binding's refusals and model discovery. */

import { describe, expect, it } from 'bun:test';

import { parseDiscoveryResponse } from '@lostgradient/model-connections';
import {
  exampleAdmissionRequest,
  exampleCapability,
  exampleConnection,
} from '@lostgradient/model-connections/testing';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';

import { createCopilotConnectionBinding } from './copilot-connection-binding';
import {
  createCopilotHost,
  createScenario,
  createStateDirectory,
  promptCanary,
  prompted,
  runTurn,
  tokenCanary,
} from './copilot-host.test-support';
import { createCopilotRunner } from './copilot-runner';
import { copilotEvents, createFakeCopilot, login } from './fake-copilot.test-support';

type Scenario = ReturnType<typeof createScenario>;

function expectNoCanary(...evidence: unknown[]): void {
  const text = evidence
    .map((value) =>
      value instanceof Error
        ? `${value.message} ${value.stack} ${JSON.stringify(value)} ${String(value.cause)}`
        : JSON.stringify(value),
    )
    .join(' ');
  expect(text).not.toContain(tokenCanary);
  expect(text).not.toContain(promptCanary);
}

/** A whole turn that succeeds, or the refusal it met. */
async function nextTurn(scenario: Scenario): Promise<unknown> {
  scenario.copilot.status = async () => ({ isAuthenticated: true, login });
  const index = scenario.copilot.clients.length;
  const turn = runTurn(scenario.runner);
  const outcome = await Promise.race([
    turn.ended.then((error) => ({ error })),
    prompted(scenario.copilot, index).then(() => undefined),
  ]);
  if (outcome !== undefined) return outcome.error;
  scenario.copilot.clients[index]!.sessions[0]!.emit(copilotEvents.idle());
  return turn.ended;
}

async function failedWith(scenario: Scenario, event: unknown): Promise<Error> {
  const turn = runTurn(scenario.runner);
  const session = await prompted(scenario.copilot, scenario.copilot.clients.length);
  session.emit(event);
  const error = (await turn.ended) as Error;
  expect(scenario.copilot.clients.at(-1)!.stopped).toBe(1);
  expectNoCanary(error, turn.events);
  return error;
}

describe('a failure the runtime reports', () => {
  const rows = [
    ['authentication', 'reauthorize', true],
    ['quota', 'quota-exhausted', false],
    ['rate_limit', 'transient', false],
    ['capacity', 'transient', false],
    ['authorization', 'operation-denied', false],
    ['policy', 'operation-denied', false],
  ] as const;
  for (const [errorType, failure, blocks] of rows) {
    it(`records ${errorType} as ${failure}`, async () => {
      const scenario = createScenario();
      const words = `${tokenCanary} ${promptCanary}`;
      expect(await failedWith(scenario, copilotEvents.error(errorType, words))).toMatchObject({
        reason: 'provider-failure',
        failure,
      });
      expect(scenario.host.reports.map((report) => report.code)).toEqual([failure]);
      expectNoCanary(scenario.host.reports);
      const next = await nextTurn(scenario);
      if (blocks) expect(next).toMatchObject({ reason: 'selection-blocked' });
      else expect(next).toBeUndefined();
    });
  }

  for (const [name, event] of [
    ['an unknown error', copilotEvents.error(tokenCanary)],
    ['an error with no type', { type: 'session.error' }],
    ['an aborted idle', copilotEvents.idle({ aborted: true })],
  ] as const) {
    it(`ends ${name} as an uncertain completion it does not record`, async () => {
      const scenario = createScenario();
      expect(await failedWith(scenario, event)).toMatchObject({ failure: 'uncertain-completion' });
      expect(scenario.host.reports).toEqual([]);
      expect(await nextTurn(scenario)).toBeUndefined();
    });
  }

  it('does not record a client that cannot be built', async () => {
    const host = createCopilotHost();
    const copilot = createFakeCopilot();
    copilot.createClient = () => {
      throw new Error(tokenCanary);
    };
    const tools = [{ name: 'noop', description: 'n', parameters: {}, execute: async () => null }];
    const runner = createCopilotRunner({ binding: host.binding(copilot), model: 'm', tools });
    const error = await runTurn(runner).ended;
    expect(error).toMatchObject({ reason: 'runtime-unavailable', failure: 'runtime-unavailable' });
    expectNoCanary(error);
    expect(host.reports).toEqual([]);
  });

  for (const [name, broken] of [
    [
      'a runtime that fails to start',
      (scenario: Scenario) => {
        scenario.copilot.start = async () => {
          throw new Error(tokenCanary);
        };
      },
    ],
    [
      'a session that cannot be opened',
      (scenario: Scenario) => {
        scenario.copilot.opening = async () => {
          throw new Error(tokenCanary);
        };
      },
    ],
  ] as const) {
    it(`does not record ${name}`, async () => {
      const scenario = createScenario();
      broken(scenario);
      const error = await runTurn(scenario.runner).ended;
      expect(error).toMatchObject({
        reason: 'runtime-unavailable',
        failure: 'runtime-unavailable',
      });
      expectNoCanary(error);
      expect(scenario.host.reports).toEqual([]);
    });
  }
});

describe('the next turn', () => {
  const unrecorded: readonly (readonly [string, (scenario: Scenario) => Promise<void>])[] = [
    [
      'a cancel',
      async (scenario) => {
        const turn = runTurn(scenario.runner);
        await prompted(scenario.copilot);
        turn.controller.abort();
        expect(await turn.ended).toBeUndefined();
      },
    ],
    [
      'an unreadable status',
      async (scenario) => {
        scenario.copilot.status = async () => 'nonsense';
        expect(await runTurn(scenario.runner).ended).toBeDefined();
      },
    ],
    [
      'a runtime that did not start',
      async (scenario) => {
        scenario.copilot.start = async () => {
          throw new Error('no');
        };
        expect(await runTurn(scenario.runner).ended).toBeDefined();
        scenario.copilot.start = async () => undefined;
      },
    ],
  ];
  for (const [name, attempt] of unrecorded) {
    it(`runs after ${name}`, async () => {
      const scenario = createScenario();
      await attempt(scenario);
      expect(await nextTurn(scenario)).toBeUndefined();
      expect(scenario.host.reports).toEqual([]);
    });
  }

  it('is refused after another account was reported', async () => {
    const scenario = createScenario();
    scenario.copilot.status = async () => ({ isAuthenticated: true, login: 'someone' });
    expect(await runTurn(scenario.runner).ended).toMatchObject({ failure: 'account-changed' });
    expect(await nextTurn(scenario)).toMatchObject({ reason: 'selection-blocked' });
  });

  it('is refused until a bad token is replaced in place', async () => {
    const scenario = createScenario();
    scenario.host.swapToken('ghp_classic');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await nextTurn(scenario)).toMatchObject({ reason: 'credential-format' });
    }
    scenario.host.swapToken(tokenCanary);
    expect(await nextTurn(scenario)).toBeUndefined();
  });

  it('is refused after an epoch change until there is a new binding', async () => {
    const scenario = createScenario();
    scenario.host.advanceEpoch();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await nextTurn(scenario)).toMatchObject({ reason: 'epoch-changed' });
    }
    const binding = scenario.host.binding(scenario.copilot);
    expect(await binding.check()).toEqual({ ok: true });
  });

  it('is refused for another connection state every time', async () => {
    const scenario = createScenario();
    const state = { sessionId: 'saved', connectionId: 'other', account: login };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await runTurn(scenario.runner, { state }).ended).toMatchObject({
        reason: 'state-mismatch',
      });
    }
    expect(await nextTurn(scenario)).toBeUndefined();
  });
});

describe('two users with one model', () => {
  it('never see each other, concurrently and after a revision change', async () => {
    const fake = createFakeCopilot();
    fake.status = async (record) => ({
      isAuthenticated: true,
      login: record.options.github.token === 'gho_second' ? 'second' : 'first',
    });
    const stateDirectory = createStateDirectory();
    const users = [
      { account: 'first', host: createCopilotHost({ id: 'connection-a' }, 'gho_first') },
      { account: 'second', host: createCopilotHost({ id: 'connection-b' }, 'gho_second') },
    ];
    const runnerFor = ({ account, host }: (typeof users)[number]) =>
      createCopilotRunner({
        binding: createCopilotConnectionBinding({
          ...host.bindingOptions(fake),
          account,
          stateDirectory,
        }),
        model: 'gpt-test',
        tools: [{ name: 'noop', description: 'n', parameters: {}, execute: async () => null }],
      });
    fake.onPrompt = (session) => session.emit(copilotEvents.idle());

    const runners = users.map((user) => runnerFor(user));
    await Promise.all(runners.map((runner) => runTurn(runner).ended));
    users[0]!.host.replaceToken('gho_third');
    fake.status = async () => ({ isAuthenticated: true, login: 'first' });
    expect(await runTurn(runners[0]!).ended).toMatchObject({ reason: 'stale-revision' });
    await runTurn(runnerFor(users[0]!)).ended;

    const seen = fake.clients.map((client) => ({
      client: client.options.github.token,
      session: client.sessions[0]!.configuration.github.token,
      directory: client.options.runtime.baseDirectory,
    }));
    expect(seen.map((each) => each.session)).toEqual(seen.map((each) => each.client));
    expect(seen.map((each) => each.client).toSorted()).toEqual([
      'gho_first',
      'gho_second',
      'gho_third',
    ]);
    const directoryOf = (token: string) => seen.find((each) => each.client === token)!.directory;
    expect(directoryOf('gho_third')).toBe(directoryOf('gho_first'));
    expect(directoryOf('gho_second')).not.toBe(directoryOf('gho_first'));
  });
});

describe('admission refusals the host records', () => {
  const rows = [
    [
      'a missing grant',
      { capability: exampleCapability({ grants: ['copilot'] }) },
      'missing-grant',
    ],
    ['a missing entitlement', { blockedThroughGeneration: 1 }, 'selection-blocked'],
  ] as const;
  for (const [name, snapshot, reason] of rows) {
    it(`builds no client for ${name}`, async () => {
      const host = createCopilotHost({}, tokenCanary, snapshot);
      const copilot = createFakeCopilot();
      expect(await rejectionOf(host.binding(copilot).listModels())).toMatchObject({ reason });
      expect(copilot.clients).toHaveLength(0);
    });
  }

  it('builds no client for an unknown deployment', async () => {
    const host = createCopilotHost();
    const copilot = createFakeCopilot();
    const options = host.bindingOptions(copilot);
    const binding = createCopilotConnectionBinding({
      ...options,
      request: { ...options.request, deployment: 'unknown' },
    });
    expect(await rejectionOf(binding.listModels())).toMatchObject({ reason: 'audience-mismatch' });
    expect(copilot.clients).toHaveLength(0);
  });
});

describe('a refusal before any client', () => {
  it('builds none for a refused admission, epoch or token', async () => {
    for (const [change, reason] of [
      [(scenario: Scenario) => scenario.host.revoke(), 'not-a-member'],
      [(scenario: Scenario) => scenario.host.advanceEpoch(), 'epoch-changed'],
      [(scenario: Scenario) => scenario.host.swapToken('ghp_classic'), 'credential-format'],
      [(scenario: Scenario) => scenario.host.swapToken('ghs_installation'), 'credential-format'],
      [(scenario: Scenario) => scenario.host.swapToken(null), 'credential-unavailable'],
      [(scenario: Scenario) => scenario.host.replaceToken('gho_next'), 'stale-revision'],
    ] as const) {
      const scenario = createScenario();
      change(scenario);
      const turn = runTurn(scenario.runner);
      expect(await turn.ended).toMatchObject({ reason, failure: undefined });
      expect(scenario.copilot.clients).toHaveLength(0);
      expect(scenario.host.reports).toEqual([]);
    }
  });

  it('accepts each user token prefix', async () => {
    for (const token of ['gho_a', 'ghu_a', 'github_pat_a']) {
      const host = createCopilotHost({}, token);
      const copilot = createFakeCopilot();
      await host.binding(copilot).listModels();
      expect(copilot.clients[0]!.options.github.token).toBe(token);
    }
  });
});

describe('createCopilotConnectionBinding', () => {
  const host = createCopilotHost();
  const copilot = createFakeCopilot();

  function refusing(shape: Parameters<typeof exampleConnection>[0]) {
    const connection = createCopilotHost(shape).connection();
    return { connection, request: exampleAdmissionRequest(connection) };
  }

  const cases: readonly (readonly [string, Record<string, unknown>, string])[] = [
    ['an api-key mode', refusing({ auth: 'api-key', billing: 'api-key' }), 'mode'],
    ['platform billing', refusing({ billing: 'platform', runtime: 'customer-managed' }), 'billing'],
    ['an organization owner', refusing({ owner: 'organization' }), 'owner'],
    ['model inference', refusing({ purpose: 'model-inference' }), 'agent-harness'],
    ['a hosted runtime', refusing({ runtime: 'hosted' }), 'hosted'],
    [
      'a saas environment',
      { request: exampleAdmissionRequest(host.connection(), { environment: 'saas' }) },
      'environment',
    ],
    ['an empty account', { account: '' }, 'account'],
    ['no client factory', { createClient: undefined }, 'createClient'],
    ['no epoch reader', { readEpoch: undefined }, 'readEpoch'],
    ['no admission', { admission: undefined }, 'admission'],
    ['a relative state directory', { stateDirectory: 'state' }, 'stateDirectory'],
    ['a missing state directory', { stateDirectory: '/no/such/directory' }, 'stateDirectory'],
    ['a malformed descriptor', { connection: {} }, 'malformed'],
  ];
  for (const [name, overrides, field] of cases) {
    it(`refuses ${name} with a TypeError naming the field`, () => {
      const attempt = () =>
        createCopilotConnectionBinding({ ...host.bindingOptions(copilot), ...overrides });
      expect(attempt).toThrow(TypeError);
      expect(attempt).toThrow(field);
    });
  }

  it('gives two users separate clients, tokens and directories', async () => {
    const fake = createFakeCopilot();
    const stateDirectory = createStateDirectory();
    const hosts = [
      createCopilotHost({ id: 'connection-a' }, 'gho_first'),
      createCopilotHost({ id: 'connection-b' }, 'gho_second'),
    ];
    await Promise.all(
      hosts.map((each) =>
        createCopilotConnectionBinding({
          ...each.bindingOptions(fake),
          stateDirectory,
        }).listModels(),
      ),
    );
    const [first, second] = fake.clients.map((client) => client.options);
    expect([first!.github.token, second!.github.token].toSorted()).toEqual([
      'gho_first',
      'gho_second',
    ]);
    expect(first!.runtime.baseDirectory).not.toBe(second!.runtime.baseDirectory);
    expect(first!.runtime.env['HOME']).not.toBe(second!.runtime.env['HOME']);
  });

  it('reads a replaced token through a new binding only', async () => {
    const fresh = createCopilotHost();
    const fake = createFakeCopilot();
    const old = fresh.binding(fake);
    fresh.replaceToken('gho_next');
    expect(await old.check()).toEqual({ ok: false, reason: 'stale-revision' });
    await fresh.binding(fake).listModels();
    expect(fake.clients.map((client) => client.options.github.token)).toEqual(['gho_next']);
  });
});

describe('listModels', () => {
  it('answers with the models and no quota, and stops the client', async () => {
    const copilot = createFakeCopilot();
    const response = await createCopilotHost().binding(copilot).listModels();
    expect(response).toEqual({
      models: [{ id: 'gpt-test', capabilities: ['vision'] }],
      health: 'healthy',
    });
    expect(parseDiscoveryResponse(response, 0).ok).toBe(true);
    expect(copilot.clients[0]!.stopped).toBe(1);
  });

  it('records only a rejected sign-in', async () => {
    for (const [status, reason, reports] of [
      [{ isAuthenticated: false }, 'provider-failure', ['reauthorize']],
      [{ isAuthenticated: true, login: 'other' }, 'identity-mismatch', []],
      [undefined, 'runtime-unavailable', []],
    ] as const) {
      const host = createCopilotHost();
      const copilot = createFakeCopilot();
      copilot.status = async () => status;
      const error = await host
        .binding(copilot)
        .listModels()
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ reason });
      expect(host.reports.map((report) => report.code)).toEqual([...reports]);
      expect(copilot.clients[0]!.stopped).toBe(1);
    }
  });

  it('refuses a model list it cannot read', async () => {
    for (const list of [null, [{}], [{ id: 1 }], [{ id: 'a' }, { id: 'a' }], { id: 'a' }]) {
      const copilot = createFakeCopilot();
      copilot.models = async () => list;
      const error = await createCopilotHost()
        .binding(copilot)
        .listModels()
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ reason: 'runtime-unavailable' });
    }
  });

  it('stops a client it was canceled on', async () => {
    const copilot = createFakeCopilot();
    const listing = Promise.withResolvers<unknown>();
    copilot.models = () => listing.promise;
    const controller = new AbortController();
    const answer = createCopilotHost()
      .binding(copilot)
      .listModels({ signal: controller.signal })
      .catch((caught: unknown) => caught);
    await waitUntil(() => copilot.clients[0]?.started === 1, { message: 'the client' });
    controller.abort();
    expect(await answer).toMatchObject({ name: 'AbortError' });
    expect(copilot.clients[0]!.stopped).toBe(1);
  });
});

describe('the token and the prompt', () => {
  it('appear in no approval, state or event', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.copilot);
    const answer = session.call('lookup', {});
    await waitUntil(() => turn.requests.length === 1, { message: 'the approval' });
    turn.requests[0]!.answer('approve');
    await answer;
    session.emit(copilotEvents.idle());
    await turn.ended;
    expectNoCanary(turn.events, turn.requests);
  });
});
