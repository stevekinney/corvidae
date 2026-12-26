import { describe, expect, it } from 'bun:test';

import type { ProviderFailureCode } from '@lostgradient/model-connections';
import { waitUntil } from '@lostgradient/testing/wait-until';

import {
  createScenario,
  promptCanary,
  prompted,
  runTurn,
  tokenCanary,
} from './copilot-host.test-support';
import { createCopilotRunner } from './copilot-runner';
import { copilotEvents, login, sessionId } from './fake-copilot.test-support';

type Scenario = ReturnType<typeof createScenario>;

/** A turn whose tool call is waiting for a person. */
async function waitingCall(scenario: Scenario) {
  const turn = runTurn(scenario.runner);
  const session = await prompted(scenario.copilot);
  const answer = session.call('lookup', { term: 'a' });
  await waitUntil(() => turn.requests.length === 1, { message: 'the approval' });
  return { turn, session, answer, request: turn.requests[0]! };
}

async function resultType(answer: Promise<{ readonly resultType: string }>): Promise<string> {
  const result = await answer;
  return result.resultType;
}

describe('a permitted turn', () => {
  it('builds one client with exactly these options and ends once', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.copilot);
    const [client] = scenario.copilot.clients;
    const { options } = client!;
    const state = options.runtime.baseDirectory.slice(0, -'/copilot'.length);
    expect(options).toEqual({
      mode: 'empty',
      runtime: {
        kind: 'spawned-stdio',
        env: { HOME: `${state}/home` },
        workingDirectory: `${state}/work`,
        baseDirectory: `${state}/copilot`,
      },
      github: { token: tokenCanary, useLoggedInUser: false },
    });
    const { configuration } = session;
    expect(configuration.github).toEqual({ token: tokenCanary });
    expect(configuration.tools.availableTools).toEqual(['custom:lookup']);
    expect(configuration.tools.definitions.map((tool) => [tool.name, tool.skipPermission])).toEqual(
      [['lookup', true]],
    );
    expect(configuration.permissions.onRequest()).toEqual({ kind: 'reject' });
    expect(configuration.systemMessage).toBeUndefined();
    expect(session.prompts).toEqual([promptCanary]);

    session.emit(copilotEvents.delta('he'));
    session.emit(copilotEvents.message('hello'));
    session.emit(copilotEvents.idle());
    expect(await turn.ended).toBeUndefined();
    expect(turn.events).toEqual([
      { type: 'state', state: { sessionId, connectionId: 'connection-1', account: login } },
      { type: 'text-delta', delta: 'he' },
      { type: 'message', text: 'hello' },
    ]);
    expect(client!.stopped).toBe(1);
    expect(session.disconnected).toBe(1);
  });

  it('runs a tool only after its approval, with the arguments that were shown', async () => {
    const scenario = createScenario();
    const { turn, session, answer, request } = await waitingCall(scenario);
    expect(scenario.executed).toEqual([]);
    expect(request).toMatchObject({
      requestId: 'call-1',
      protocol: 'copilot',
      action: 'command',
      command: 'lookup {"term":"a"}',
      prompt: 'Copilot asks to run lookup',
    });
    request.answer('approve');
    expect(await answer).toEqual({ resultType: 'success', textResultForLlm: '{"found":true}' });
    expect(scenario.executed).toEqual([{ term: 'a' }]);
    session.emit(copilotEvents.idle());
    expect(await turn.ended).toBeUndefined();
    const call = { id: 'call-1', name: 'lookup', arguments: { term: 'a' } };
    expect(turn.events.slice(1)).toEqual([
      { type: 'tool-start', call },
      { type: 'tool', call, outcome: 'success', output: { found: true } },
    ]);
  });

  for (const outcome of ['deny', 'closed'] as const) {
    it(`does not run a tool answered ${outcome}`, async () => {
      const scenario = createScenario();
      const { turn, answer, request } = await waitingCall(scenario);
      request.answer(outcome);
      expect(await resultType(answer)).toBe('rejected');
      expect(scenario.executed).toEqual([]);
      turn.controller.abort();
      await turn.ended;
    });
  }

  it('rejects a call with no id, a repeated id, another session or another name', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.copilot);
    for (const invocation of [
      { toolCallId: '' },
      { toolCallId: 7 },
      { sessionId: 'other' },
      { toolName: 'other' },
    ]) {
      expect(await resultType(session.call('lookup', {}, invocation))).toBe('rejected');
    }
    const first = session.call('lookup', {});
    await waitUntil(() => turn.requests.length === 1, { message: 'the approval' });
    expect(await resultType(session.call('lookup', {}))).toBe('rejected');
    turn.requests[0]!.answer('deny');
    await first;
    // Arguments that cannot be shown are never asked about.
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    for (const [index, input] of [cycle, { big: 1n }, () => undefined].entries()) {
      expect(await resultType(session.call('lookup', input, { toolCallId: `bad-${index}` }))).toBe(
        'rejected',
      );
    }
    expect(turn.requests).toHaveLength(1);
    expect(scenario.executed).toEqual([]);
    turn.controller.abort();
    await turn.ended;
  });

  it("passes on nothing a tool's error says", async () => {
    const scenario = createScenario({
      tool: async () => {
        throw new Error(tokenCanary);
      },
    });
    const { turn, answer, request } = await waitingCall(scenario);
    request.answer('approve');
    expect(await answer).toEqual({ resultType: 'failure', textResultForLlm: 'The tool failed.' });
    turn.controller.abort();
    await turn.ended;
    expect(JSON.stringify(turn.events)).not.toContain(tokenCanary);
  });
});

describe('an approval that comes too late', () => {
  const changes: readonly (readonly [string, (scenario: Scenario) => void, string])[] = [
    ['the grant was revoked', (scenario) => scenario.host.revoke(), 'not-a-member'],
    [
      'the grant was replaced',
      (scenario) => scenario.host.replaceToken('gho_next'),
      'stale-revision',
    ],
    [
      'the stored token changed',
      (scenario) => scenario.host.swapToken('gho_next'),
      'stale-revision',
    ],
    ['the epoch changed', (scenario) => scenario.host.advanceEpoch(), 'epoch-changed'],
  ];
  for (const [name, change, reason] of changes) {
    it(`runs nothing once ${name}`, async () => {
      const scenario = createScenario();
      const { turn, session, answer, request } = await waitingCall(scenario);
      change(scenario);
      request.answer('approve');
      expect(await resultType(answer)).toBe('rejected');
      expect(await turn.ended).toMatchObject({ reason });
      expect(scenario.executed).toEqual([]);
      expect(scenario.copilot.clients[0]!.stopped).toBe(1);
      expect(await resultType(session.call('lookup', {}, { toolCallId: 'later' }))).toBe(
        'rejected',
      );
    });
  }

  it('runs nothing after a cancel, and closes the open approval', async () => {
    const scenario = createScenario();
    const { turn, answer, request } = await waitingCall(scenario);
    turn.controller.abort();
    expect(await resultType(answer)).toBe('rejected');
    request.answer('approve');
    expect(await turn.ended).toBeUndefined();
    expect(request.signal.aborted).toBe(true);
    expect(scenario.executed).toEqual([]);
    expect(scenario.copilot.clients[0]!.stopped).toBe(1);
    expect(scenario.host.reports).toEqual([]);
  });

  it('runs nothing after the runtime is lost', async () => {
    const scenario = createScenario();
    const { turn, session, answer, request } = await waitingCall(scenario);
    session.lose();
    expect(await turn.ended).toMatchObject({ reason: 'runtime-unavailable' });
    expect(await resultType(answer)).toBe('rejected');
    expect(request.signal.aborted).toBe(true);
    expect(scenario.copilot.clients[0]!.stopped).toBe(1);
    expect(scenario.copilot.clients[0]!.sessions[0]!.prompts).toHaveLength(1);
    expect(scenario.executed).toEqual([]);
  });
});

describe('cancel', () => {
  it('before the start builds nothing', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    turn.controller.abort();
    expect(await turn.ended).toBeUndefined();
    expect(scenario.copilot.clients).toHaveLength(0);
  });

  it('while the client starts stops it at once and again on arrival', async () => {
    const scenario = createScenario();
    const starting = Promise.withResolvers<void>();
    scenario.copilot.start = () => starting.promise;
    const turn = runTurn(scenario.runner);
    await waitUntil(() => scenario.copilot.clients.length === 1, { message: 'the client' });
    turn.controller.abort();
    expect(await turn.ended).toBeUndefined();
    const client = scenario.copilot.clients[0]!;
    expect(client.stopped).toBe(1);
    starting.resolve();
    await waitUntil(() => client.stopped === 2, { message: 'the second stop' });
    expect(client.sessions).toHaveLength(0);
  });

  it('by detaching stops the client', async () => {
    const scenario = createScenario();
    const detaching = new AbortController();
    const turn = runTurn(scenario.runner, { detaching: detaching.signal });
    await prompted(scenario.copilot);
    detaching.abort();
    expect(await turn.ended).toBeUndefined();
    expect(scenario.copilot.clients[0]!.stopped).toBe(1);
  });
});

describe('the identity check', () => {
  const statuses: readonly (readonly [string, unknown, string, readonly ProviderFailureCode[]])[] =
    [
      ['signed out', { isAuthenticated: false }, 'provider-failure', ['reauthorize']],
      [
        'another login',
        { isAuthenticated: true, login: 'someone' },
        'identity-mismatch',
        ['account-changed'],
      ],
      [
        'a stored login',
        { isAuthenticated: true, authType: 'user', login },
        'identity-mismatch',
        ['account-changed'],
      ],
      [
        'the gh login',
        { isAuthenticated: true, authType: 'gh-cli', login },
        'identity-mismatch',
        ['account-changed'],
      ],
      ['nothing', undefined, 'runtime-unavailable', []],
      ['a word', 'yes', 'runtime-unavailable', []],
      ['a truncated status', { authType: 'token', login }, 'runtime-unavailable', []],
      ['no login', { isAuthenticated: true }, 'runtime-unavailable', []],
      ['a login while signed out', { isAuthenticated: false, login }, 'runtime-unavailable', []],
      [
        'a malformed source',
        { isAuthenticated: true, authType: 1, login },
        'runtime-unavailable',
        [],
      ],
    ];
  for (const [name, status, reason, reports] of statuses) {
    it(`makes no session on ${name}`, async () => {
      const scenario = createScenario();
      scenario.copilot.status = async () => status;
      expect(await runTurn(scenario.runner).ended).toMatchObject({ reason });
      expect(scenario.copilot.clients[0]!.sessions).toHaveLength(0);
      expect(scenario.copilot.clients[0]!.stopped).toBe(1);
      expect(scenario.host.reports.map((report) => report.code)).toEqual([...reports]);
    });
  }

  it('is followed by another authorization check before the session', async () => {
    const scenario = createScenario();
    scenario.copilot.status = async () => {
      scenario.host.revoke();
      return { isAuthenticated: true, login };
    };
    expect(await runTurn(scenario.runner).ended).toMatchObject({ reason: 'not-a-member' });
    expect(scenario.copilot.clients[0]!.sessions).toHaveLength(0);
  });

  it('sends no prompt when authorization ends while the session opens', async () => {
    const scenario = createScenario();
    scenario.copilot.opening = async () => scenario.host.revoke();
    expect(await runTurn(scenario.runner).ended).toMatchObject({ reason: 'not-a-member' });
    expect(scenario.copilot.clients[0]!.sessions[0]!.prompts).toEqual([]);
  });
});

describe('a later turn', () => {
  async function completed(scenario: Scenario, index: number, state?: Record<string, string>) {
    const turn = runTurn(scenario.runner, state === undefined ? {} : { state });
    const session = await prompted(scenario.copilot, index);
    session.emit(copilotEvents.idle());
    await turn.ended;
    return { turn, session };
  }

  it('resumes the same connection and account', async () => {
    const scenario = createScenario();
    const state = { sessionId: 'saved', connectionId: 'connection-1', account: login };
    const { session } = await completed(scenario, 0, state);
    expect(session.resumed).toBe('saved');
  });

  for (const [name, state] of [
    ['another connection', { sessionId: 'saved', connectionId: 'other', account: login }],
    ['another account', { sessionId: 'saved', connectionId: 'connection-1', account: 'other' }],
    ['no session', { connectionId: 'connection-1', account: login }],
  ] as const) {
    it(`refuses state for ${name}`, async () => {
      const scenario = createScenario();
      expect(await runTurn(scenario.runner, { state }).ended).toMatchObject({
        reason: 'state-mismatch',
      });
      expect(scenario.copilot.clients).toHaveLength(0);
    });
  }

  it('is refused while the session has a live turn', async () => {
    const scenario = createScenario();
    const first = runTurn(scenario.runner);
    const session = await prompted(scenario.copilot);
    const state = { sessionId, connectionId: 'connection-1', account: login };
    expect(await runTurn(scenario.runner, { state }).ended).toMatchObject({
      reason: 'session-busy',
    });
    session.emit(copilotEvents.idle());
    await first.ended;
    await completed(scenario, 1, state);
  });
});

describe('the events', () => {
  it('drops what it cannot read', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.copilot);
    for (const event of [
      null,
      'session.idle',
      {},
      { type: 'assistant.message' },
      { type: 'assistant.message', data: { content: 3 } },
      { type: 'assistant.message_delta', data: [] },
      { ...copilotEvents.message('from a sub-agent'), agentId: 'sub' },
      { ...copilotEvents.idle(), agentId: 'sub' },
    ]) {
      session.emit(event);
    }
    session.emit(copilotEvents.idle());
    expect(await turn.ended).toBeUndefined();
    expect(turn.events.map((event) => event.type)).toEqual(['state']);
  });
});

describe('createCopilotRunner', () => {
  const tool = { name: 'a', description: 'b', parameters: {}, execute: async () => null };
  const cases: readonly (readonly [string, Record<string, unknown>, string])[] = [
    ['no model', { model: '' }, 'model'],
    ['no tools', { tools: undefined }, 'tools'],
    ['a bad name', { tools: [{ ...tool, name: 'a b' }] }, 'name'],
    ['a repeated name', { tools: [tool, tool] }, 'name'],
    ['no executor', { tools: [{ ...tool, execute: undefined }] }, 'execute'],
    ['no parameters', { tools: [{ ...tool, parameters: null }] }, 'parameters'],
    ['empty instructions', { instructions: '' }, 'instructions'],
    ['a binding it did not make', { binding: {} }, 'binding'],
  ];
  for (const [name, overrides, field] of cases) {
    it(`refuses ${name}`, () => {
      const scenario = createScenario();
      const binding = scenario.host.binding(scenario.copilot);
      const attempt = () =>
        createCopilotRunner({ binding, model: 'm', tools: [tool], ...overrides });
      expect(attempt).toThrow(TypeError);
      expect(attempt).toThrow(field);
    });
  }
});
