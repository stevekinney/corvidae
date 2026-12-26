/** Every row of the failure table: what is thrown, what is recorded and what the next turn does. */

import { describe, expect, it } from 'bun:test';

import {
  createScenario,
  keyCanary,
  promptCanary,
  prompted,
  runTurn,
  type Scenario,
} from './claude-host.test-support';
import { claudeMessages, sessionId } from './fake-claude.test-support';

/** A whole turn that succeeds, or the refusal it met. */
async function nextTurn(scenario: Scenario): Promise<unknown> {
  const index = scenario.claude.sessions.length;
  scenario.claude.initialize = async () => ({
    account: { apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' },
  });
  const turn = runTurn(scenario.runner);
  const outcome = await Promise.race([
    turn.ended.then((error) => ({ error })),
    prompted(scenario.claude, index).then(() => undefined),
  ]);
  if (outcome !== undefined) return outcome.error;
  scenario.claude.sessions[index]!.send(claudeMessages.success());
  return turn.ended;
}

async function failedWith(scenario: Scenario, message: unknown): Promise<Error> {
  const turn = runTurn(scenario.runner);
  const session = await prompted(scenario.claude, scenario.claude.sessions.length);
  session.send(message);
  const error = (await turn.ended) as Error;
  expect(session.closed).toBe(1);
  expect(turn.events.filter((event) => event.type !== 'state')).toEqual([]);
  expectNoCanary(error, turn.events);
  return error;
}

function expectNoCanary(...evidence: unknown[]): void {
  const text = evidence
    .map((value) =>
      value instanceof Error
        ? `${value.message} ${value.stack} ${JSON.stringify(value)} ${String(value.cause)}`
        : JSON.stringify(value),
    )
    .join(' ');
  expect(text).not.toContain(keyCanary);
  expect(text).not.toContain(promptCanary);
}

const recorded = [
  ['authentication_failed', 'reauthorize', true],
  ['rate_limit', 'transient', false],
  ['overloaded', 'transient', false],
  ['server_error', 'transient', false],
  ['billing_error', 'quota-exhausted', false],
  ['oauth_org_not_allowed', 'operation-denied', false],
  ['account_on_hold', 'operation-denied', false],
  ['verification_required', 'operation-denied', false],
] as const;

describe('a failure the SDK reports', () => {
  for (const [error, failure, blocks] of recorded) {
    it(`records ${error} as ${failure} and ${blocks ? 'blocks' : 'allows'} the next turn`, async () => {
      const scenario = createScenario();
      const thrown = await failedWith(
        scenario,
        claudeMessages.failed(error, `${keyCanary} ${promptCanary}`),
      );
      expect(thrown).toMatchObject({ reason: 'provider-failure', failure });
      expect(scenario.host.reports.map((report) => report.code)).toEqual([failure]);
      expectNoCanary(scenario.host.reports);
      const next = await nextTurn(scenario);
      if (blocks) expect(next).toMatchObject({ reason: 'selection-blocked' });
      else expect(next).toBeUndefined();
    });
  }

  const unrecorded: readonly (readonly [string, unknown])[] = [
    ['another assistant error', claudeMessages.failed('invalid_request')],
    ['an unknown assistant error', claudeMessages.failed(`new ${keyCanary}`)],
    [
      'an error result',
      { type: 'result', subtype: 'error_during_execution', session_id: sessionId },
    ],
    [
      'a success result marked as an error',
      { type: 'result', subtype: 'success', is_error: true, session_id: sessionId },
    ],
  ];
  for (const [name, message] of unrecorded) {
    it(`ends ${name} as an uncertain completion it does not record`, async () => {
      const scenario = createScenario();
      expect(await failedWith(scenario, message)).toMatchObject({
        reason: 'provider-failure',
        failure: 'uncertain-completion',
      });
      expect(scenario.host.reports).toEqual([]);
      expect(await nextTurn(scenario)).toBeUndefined();
    });
  }

  it('drops malformed and truncated messages rather than ending on them', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    for (const message of [
      null,
      'result',
      42,
      {},
      { type: 'assistant' },
      { type: 'assistant', message: { content: 'text' } },
      { type: 'assistant', message: { content: [null, { type: 'tool_use', id: 1 }] } },
      { type: 'user', message: { content: [{ type: 'tool_result' }] } },
      { type: 'stream_event', event: { type: 'content_block_delta' } },
      { type: 'assistant', parent_tool_use_id: 'sub', error: 'authentication_failed' },
      claudeMessages.toolResult('never-called', 'x'),
    ]) {
      session.send(message);
    }
    session.end();
    expect(await turn.ended).toMatchObject({ reason: 'runtime-unavailable' });
    expect(turn.events.map((event) => event.type)).toEqual(['state']);
  });
});

describe('a mismatched credential report', () => {
  it('records account-changed and blocks the next turn', async () => {
    const scenario = createScenario();
    scenario.claude.initialize = async () => ({
      account: { apiKeySource: 'oauth', apiProvider: 'firstParty' },
    });
    expect(await runTurn(scenario.runner).ended).toMatchObject({
      reason: 'credential-source-mismatch',
      failure: 'account-changed',
    });
    expect(scenario.host.reports.map((report) => report.code)).toEqual(['account-changed']);
    expect(await nextTurn(scenario)).toMatchObject({ reason: 'selection-blocked' });
  });
});

describe('what is not recorded', () => {
  it('lets the next turn run after an unreadable report, a lost process and a cancel', async () => {
    const scenario = createScenario();
    scenario.claude.initialize = async () => ({});
    expect(await runTurn(scenario.runner).ended).toMatchObject({ reason: 'runtime-unavailable' });
    expect(await nextTurn(scenario)).toBeUndefined();

    const lost = runTurn(scenario.runner);
    const session = await prompted(scenario.claude, 2);
    session.fail(new Error('gone'));
    expect(await lost.ended).toMatchObject({ reason: 'runtime-unavailable' });
    expect(await nextTurn(scenario)).toBeUndefined();

    const canceled = runTurn(scenario.runner);
    await prompted(scenario.claude, 4);
    canceled.controller.abort();
    expect(await canceled.ended).toBeUndefined();
    expect(await nextTurn(scenario)).toBeUndefined();
    expect(scenario.host.reports).toEqual([]);
  });

  it('refuses an admission refusal with its own reason until the host fixes it', async () => {
    const scenario = createScenario();
    scenario.host.revoke();
    expect(await runTurn(scenario.runner).ended).toMatchObject({
      reason: 'not-a-member',
      failure: undefined,
    });
    expect(scenario.claude.sessions).toHaveLength(0);
    scenario.host.restore();
    expect(await nextTurn(scenario)).toBeUndefined();
  });

  it('refuses a changed epoch every time, until a new binding', async () => {
    const scenario = createScenario();
    scenario.host.advanceEpoch();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await runTurn(scenario.runner).ended).toMatchObject({ reason: 'epoch-changed' });
    }
    expect(scenario.claude.sessions).toHaveLength(0);
  });

  it('refuses a key without the prefix until the host stores a proper one', async () => {
    const scenario = createScenario();
    for (const key of ['sk-ant-oat01-plan-token', 'secret']) {
      scenario.host.swapKey(key);
      expect(await runTurn(scenario.runner).ended).toMatchObject({
        reason: 'credential-format',
        failure: undefined,
      });
    }
    expect(scenario.claude.sessions).toHaveLength(0);
    scenario.host.swapKey(null);
    expect(await runTurn(scenario.runner).ended).toMatchObject({
      reason: 'credential-unavailable',
    });
    scenario.host.swapKey(keyCanary);
    expect(await nextTurn(scenario)).toBeUndefined();
    expect(scenario.host.reports).toEqual([]);
  });

  it('refuses another connection state every time', async () => {
    const scenario = createScenario();
    const state = { sessionId, connectionId: 'other', account: 'account-label' };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await runTurn(scenario.runner, { state }).ended).toMatchObject({
        reason: 'state-mismatch',
      });
    }
    expect(scenario.host.reports).toEqual([]);
  });
});

describe('the key and the prompt', () => {
  it('appear in no approval, state or event', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const answer = session.ask('Write', { file_path: 'a.txt', content: 'x' });
    session.send(claudeMessages.delta('answer'));
    session.send(claudeMessages.success());
    await turn.ended;
    await answer;
    expectNoCanary(turn.events, turn.approvals.requests);
  });
});
