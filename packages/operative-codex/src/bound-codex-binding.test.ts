import type { CodexConnectRequest } from '@lostgradient/codex-app-server';
import { exampleAdmissionSnapshot } from '@lostgradient/model-connections/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import {
  KEY_SENTINEL,
  SENTINEL,
  codexConnection,
  gate,
  hostFixture,
} from './bound-codex.test-support.ts';
import { createBoundCodexChildRun } from './create-bound-codex-child-run.ts';
import { createBoundCodexSession } from './create-bound-codex-session.ts';
import { fakeItems } from './fake-codex-daemon.test-support.ts';

let host = hostFixture();
afterEach(() => host.daemon.dispose());
const fresh = () => {
  host.daemon.dispose();
  host = hostFixture();
  return host;
};

const session = (extra: Record<string, unknown> = {}) =>
  createBoundCodexSession({
    ...host.bindingOptions(),
    directory: '/work/app',
    approve: host.approve,
    ...extra,
  });
const children = (extra: Record<string, unknown> = {}) =>
  createBoundCodexChildRun({
    ...host.bindingOptions(),
    directories: { app: '/work/app', docs: '/work/docs' },
    approve: host.approve,
    ...extra,
  });

/** Nothing the host connected may remain open, and nothing may be closed twice. */
function expectReleasedOnce(): void {
  expect(host.daemon.clients.length).toBe(host.daemon.connects.length);
  expect(host.daemon.clients.map((client) => client.closes)).toEqual(
    host.daemon.clients.map(() => 1),
  );
  expect(host.daemon.counters.closes).toBe(host.daemon.clients.length);
}

describe('AC1: a run starts under the selected account and mode', () => {
  it('starts a direct turn on a plan token for the selected account and reads no other credential', async () => {
    fresh();
    const direct = session();
    const run = direct.send('write the report');
    const started = await run.started;
    expect(started).toBeDefined();
    host.daemon.latest?.item(fakeItems.agentMessage('m1', 'done'));
    host.daemon.latest?.complete('completed');
    expect(await run.settled).toMatchObject({ status: 'completed', message: 'done' });
    expect(host.daemon.connects).toEqual([{ mode: 'start', billing: 'plan-token' }]);
    expect(host.daemon.threadParameters).toEqual([
      { cwd: '/work/app', sandbox: 'workspace-write', approvalPolicy: 'untrusted' },
    ]);
    expect(host.daemon.inputs).toEqual(['write the report']);
    expect(host.credentials.reads.every((reference) => reference === 'vault/plan')).toBe(true);
    expect(direct.threadId).toBe(started?.threadId);
    expectReleasedOnce();
  });

  it('starts a delegated child on a plan token in the named directory only', async () => {
    fresh();
    const delegated = children();
    const run = delegated.start({ task: 'fix the docs', directory: 'docs' });
    await run.started;
    host.daemon.latest?.item(fakeItems.fileChange('f1', ['a.md']));
    host.daemon.latest?.complete('completed');
    expect(await run.settled).toMatchObject({ status: 'completed', changedFiles: ['a.md'] });
    expect(host.daemon.threadParameters[0]?.cwd).toBe('/work/docs');
    expect(host.daemon.connects).toEqual([{ mode: 'start', billing: 'plan-token' }]);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
    expectReleasedOnce();
  });

  it('refuses a directory the host never named and one another child holds, touching nothing', async () => {
    fresh();
    const delegated = children();
    const unknown = delegated.start({ task: 'x', directory: 'toString' });
    expect(await unknown.settled).toEqual({ status: 'refused', reason: 'unknown-directory' });
    const first = delegated.start({ task: 'one', directory: 'app' });
    const second = delegated.start({ task: 'two', directory: 'app' });
    expect(await second.settled).toEqual({ status: 'refused', reason: 'directory-busy' });
    await first.started;
    host.daemon.latest?.complete('completed');
    await first.settled;
    // The directory is free again once its child has ended.
    const third = delegated.start({ task: 'three', directory: 'app' });
    await third.started;
    host.daemon.latest?.complete('completed');
    const thirdOutcome = await third.settled;
    expect(thirdOutcome.status).toBe('completed');
    expectReleasedOnce();
  });

  it('never moves a session that waits for its connection onto an API key after the connection is replaced', async () => {
    fresh();
    host.daemon.gates.connect = gate();
    const run = session().send('wait for the daemon');
    await waitUntil(() => host.daemon.connects.length === 1, { message: 'the connect to park' });
    // While it waits, the host replaces the connection and an API key is what is signed in.
    host.replace();
    host.daemon.identity = { ...host.daemon.identity, billing: 'api-key' };
    host.daemon.gates.connect.resolve();
    expect(await run.settled).toEqual({ status: 'refused', reason: 'stale-revision' });
    expect(host.daemon.counters.startTurns).toBe(0);
    expect(host.daemon.connects.map((connect) => connect.billing)).toEqual(['plan-token']);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
    expectReleasedOnce();
  });

  it('refuses a connection the host revoked before the run began, with no read and no connect', async () => {
    fresh();
    host.revoke();
    const run = session().send('x');
    expect(await run.settled).toEqual({ status: 'refused', reason: 'not-a-member' });
    expect(host.credentials.reads).toEqual([]);
    expect(host.daemon.connects).toEqual([]);
  });

  it('refuses a daemon the host now signs in as another account or billing source, connecting nothing', async () => {
    fresh();
    host.daemon.identity = { ...host.daemon.identity, account: 'account-2' };
    expect(await session().send('x').settled).toEqual({
      status: 'refused',
      reason: 'identity-changed',
    });
    host.daemon.identity = { ...host.daemon.identity, account: 'account-1', billing: 'api-key' };
    expect(await children().start({ task: 'x', directory: 'app' }).settled).toEqual({
      status: 'refused',
      reason: 'identity-changed',
    });
    expect(host.daemon.connects).toEqual([]);
    expect(host.daemon.clients).toEqual([]);
  });

  it('refuses a client that reports a billing source other than the one selected, and closes it once', async () => {
    fresh();
    const original = host.daemon.lifecycle.connect.bind(host.daemon.lifecycle);
    host.daemon.lifecycle.connect = async (request?: CodexConnectRequest) => {
      const client = await original(request);
      client.billing = 'api-key';
      return client;
    };
    expect(await session().send('x').settled).toEqual({
      status: 'refused',
      reason: 'billing-mismatch',
    });
    expectReleasedOnce();
  });

  it('does not create the turn when the connection is replaced while the thread starts, and closes the client once', async () => {
    fresh();
    host.daemon.gates.startThread = gate();
    const run = session().send('x');
    await waitUntil(() => host.daemon.counters.startThreads === 1, { message: 'thread started' });
    host.replace();
    host.daemon.gates.startThread.resolve();
    expect(await run.settled).toEqual({
      status: 'refused',
      reason: 'stale-revision',
    });
    expect(host.daemon.counters.startTurns).toBe(0);
    expectReleasedOnce();
  });

  it('stops a turn the host replaced while it was being created, and ends it refused', async () => {
    fresh();
    host.daemon.gates.startTurn = gate();
    // The parked start has already been admitted, so only the check after it can see the change.
    const run = session().send('x');
    await waitUntil(() => host.daemon.counters.startThreads === 1, { message: 'thread started' });
    await waitUntil(() => host.credentials.reads.length >= 2, { message: 'admitted for the turn' });
    host.replace();
    host.daemon.gates.startTurn.resolve();
    expect(await run.settled).toMatchObject({ status: 'refused', reason: 'stale-revision' });
    expectReleasedOnce();
  });

  it('records a failed turn start with the host, spends the selection and retries nothing', async () => {
    fresh();
    host.daemon.startTurnFailure = new Error(`provider rejected ${SENTINEL} and ${KEY_SENTINEL}`);
    const direct = session();
    const outcome = await direct.send('x').settled;
    expect(outcome).toEqual({
      status: 'failed',
      code: 'uncertain-completion',
      threadId: 'thread-1',
    });
    expect(JSON.stringify(outcome)).not.toContain(SENTINEL);
    expect(host.failures.reports.length).toBe(1);
    // The host's own failure record now blocks the selection, in a fresh snapshot.
    host.policy.set(
      host.connection.id,
      exampleAdmissionSnapshot(host.connection, {
        blockedThroughGeneration: host.failures.blockedThrough('user-1', 'workspace-1'),
      }),
    );
    host.daemon.startTurnFailure = undefined;
    const before = host.daemon.connects.length;
    expect(await direct.send('again').settled).toEqual({
      status: 'refused',
      reason: 'selection-blocked',
    });
    expect(host.daemon.connects.length).toBe(before);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
  });

  it('stops a turn when the host epoch moves while it is being created, and never on an epoch it did not read', async () => {
    fresh();
    let epoch = 1;
    host.daemon.gates.startTurn = gate();
    const run = session({ readEpoch: async () => epoch }).send('x');
    await waitUntil(() => host.daemon.counters.startThreads === 1, { message: 'thread started' });
    await waitUntil(() => host.credentials.reads.length >= 2, { message: 'admitted for the turn' });
    epoch = 2;
    host.daemon.gates.startTurn.resolve();
    expect(await run.settled).toMatchObject({ status: 'refused', reason: 'epoch-changed' });
    expect(host.daemon.counters.interrupts).toBe(1);
    expectReleasedOnce();
  });

  it('refuses a run whose epoch moved while its authorization was being read, connecting nothing', async () => {
    fresh();
    let reads = 0;
    // The first read opens the check and the second closes it, after admission has judged.
    const run = session({ readEpoch: async () => (reads++ === 0 ? 1 : 2) }).send('x');
    expect(await run.settled).toEqual({ status: 'refused', reason: 'epoch-changed' });
    expect(host.daemon.connects).toEqual([]);
  });

  it('refuses a run whose epoch moved before the turn was admitted, creating no turn', async () => {
    fresh();
    let epoch = 1;
    host.daemon.gates.connect = gate();
    const run = session({ readEpoch: async () => epoch }).send('x');
    await waitUntil(() => host.daemon.connects.length === 1, { message: 'the connect to park' });
    epoch = 2;
    host.daemon.gates.connect.resolve();
    expect(await run.settled).toEqual({ status: 'refused', reason: 'epoch-changed' });
    expect(host.daemon.counters.startTurns).toBe(0);
    expectReleasedOnce();
  });

  it('runs one turn at a time per session and refuses the second without touching the host', async () => {
    fresh();
    const direct = session();
    const first = direct.send('one');
    const reads = host.credentials.reads.length;
    const second = direct.send('two');
    expect(await second.settled).toEqual({ status: 'refused', reason: 'session-busy' });
    expect(host.credentials.reads.length).toBe(reads);
    await first.started;
    host.daemon.latest?.complete('completed');
    await first.settled;
    // The next turn resumes the thread the first one started.
    const third = direct.send('three');
    await third.started;
    expect(host.daemon.counters.resumedThreads).toBe(1);
    host.daemon.latest?.complete('completed');
    await third.settled;
    expectReleasedOnce();
  });

  it('runs concurrent direct sessions and delegated children, each released once', async () => {
    fresh();
    const left = session().send('left');
    const right = children().start({ task: 'right', directory: 'docs' });
    const third = children().start({ task: 'third', directory: 'app' });
    await Promise.all([left.started, right.started, third.started]);
    for (const turn of host.daemon.turns.values()) turn.complete('completed');
    const outcomes = await Promise.all([left.settled, right.settled, third.settled]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      'completed',
      'completed',
      'completed',
    ]);
    expect(host.daemon.connects.map((connect) => connect.mode)).toEqual([
      'start',
      'reuse',
      'reuse',
    ]);
    expectReleasedOnce();
  });
});

describe('public input is validated at the boundary', () => {
  const base = () => host.bindingOptions();
  const refuse = (options: unknown) => () =>
    createBoundCodexSession({
      ...(options as object),
      directory: '/work/app',
      approve: host.approve,
    } as never);

  it('rejects a malformed, truncated or contradictory connection without echoing a value', () => {
    fresh();
    const secret = { ...host.connection, reference: 'sk-live-should-never-print' };
    expect(refuse({ ...base(), connection: secret })).toThrow(/raw-secret/);
    try {
      refuse({ ...base(), connection: secret })();
    } catch (error) {
      expect(String(error)).not.toContain('sk-live-should-never-print');
    }
    expect(refuse({ ...base(), connection: null })).toThrow(TypeError);
    expect(refuse({ ...base(), connection: { version: 1 } })).toThrow(/missing-field/);
    expect(refuse({ ...base(), connection: { ...host.connection, version: 2 } })).toThrow(
      /unknown-version/,
    );
    // Contradictory: plan billing on an api-key authentication.
    expect(refuse({ ...base(), connection: { ...host.connection, auth: 'api-key' } })).toThrow(
      /contradict|invalid|plan/i,
    );
  });

  it('rejects a connection Codex cannot run: hosted, another purpose, or another mode', () => {
    fresh();
    for (const connection of [
      codexConnection({ runtime: 'hosted', audience: 'hosted-eu' }),
      codexConnection({ purpose: 'model-inference' }),
      codexConnection({ auth: 'none', billing: 'none', reference: undefined }),
    ]) {
      expect(
        refuse({
          ...base(),
          connection,
          request: { ...base().request, mode: connection.auth, billing: connection.billing },
        }),
      ).toThrow(TypeError);
    }
  });

  it('rejects a claim that contradicts its connection, or that is missing or inherits a field', () => {
    fresh();
    expect(refuse({ ...base(), request: { ...base().request, billing: 'api-key' } })).toThrow(
      /contradicts/,
    );
    expect(refuse({ ...base(), request: { ...base().request, selectionId: '' } })).toThrow(
      /selectionId/,
    );
    expect(refuse({ ...base(), request: { ...base().request, workload: 'batch' } })).toThrow(
      /workload/,
    );
    expect(refuse({ ...base(), request: null })).toThrow(TypeError);
    // A field supplied only by the prototype is not the caller's claim.
    const inherited = Object.create(base().request) as object;
    expect(refuse({ ...base(), request: inherited })).toThrow(/workload/);
    expect(refuse({ ...base(), account: '' })).toThrow(/account/);
  });

  it('copies the descriptor and the claim before anything awaits', async () => {
    fresh();
    const connection = { ...host.connection };
    const request = { ...base().request };
    const direct = createBoundCodexSession({
      ...base(),
      connection,
      request,
      directory: '/work/app',
      approve: host.approve,
    });
    // Mutations after creation change nothing the run judges.
    (connection as { revision: number }).revision = 99;
    (request as { selectionId: string }).selectionId = 'someone-elses';
    const run = direct.send('x');
    await run.started;
    host.daemon.latest?.complete('completed');
    const outcome = await run.settled;
    expect(outcome.status).toBe('completed');
  });

  it('rejects a message, task or directory that is not text', () => {
    fresh();
    expect(() => session().send('')).toThrow(TypeError);
    expect(() => session().send(7 as never)).toThrow(TypeError);
    expect(() => children().start({ task: '', directory: 'app' })).toThrow(TypeError);
    expect(() =>
      createBoundCodexChildRun({ ...base(), directories: { app: '' }, approve: host.approve }),
    ).toThrow(/absolute path/);
  });
});
