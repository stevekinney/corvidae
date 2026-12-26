/**
 * AC1: the existing runners, held to one connection revision, start under the selected account and
 * mode, and a replaced or revoked connection cannot move a waiting call onto an available API key or
 * an unrelated daemon. Each case runs the real runner over the fake daemon and the host's own
 * records, and parks the call at a barrier the test opens.
 */
import type { CodexConnectRequest } from '@lostgradient/codex-app-server';
import { exampleAdmissionSnapshot } from '@lostgradient/model-connections/testing';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import {
  KEY_SENTINEL,
  SENTINEL,
  codexConnection,
  collectTurn,
  errorOf,
  gate,
  hostFixture,
  type TurnOutcome,
} from './bound-codex.test-support.ts';
import {
  createCodexConnectionBinding,
  type CodexRefusalReason,
} from './codex-connection-binding.ts';
import { CodexConnectionRefusedError } from './errors.ts';
import { fakeItems } from './fake-codex-daemon.test-support.ts';

let host = hostFixture();
afterEach(() => host.daemon.dispose());
const fresh = () => {
  host.daemon.dispose();
  host = hostFixture();
  return host;
};

/** Runs one direct turn through the existing session runner. */
const turn = (runner: ReturnType<typeof host.session>, message = 'write the report') =>
  collectTurn(runner.runTurn(host.turnInput({ message })));

/** Nothing the host connected may remain open, and nothing may be closed twice. */
function expectReleasedOnce(): void {
  expect(host.daemon.clients.length).toBe(host.daemon.connects.length);
  expect(host.daemon.clients.map((client) => client.closes)).toEqual(
    host.daemon.clients.map(() => 1),
  );
  expect(host.daemon.counters.closes).toBe(host.daemon.clients.length);
}

function expectRefused(outcome: TurnOutcome, reason: CodexRefusalReason): void {
  expect(outcome.error).toBeInstanceOf(CodexConnectionRefusedError);
  expect((outcome.error as CodexConnectionRefusedError).reason).toBe(reason);
  // A refusal names a code, never a credential.
  expect(String(outcome.error)).not.toContain(SENTINEL);
  expect(String(outcome.error)).not.toContain(KEY_SENTINEL);
}

describe('AC1: a call starts under the selected account and mode', () => {
  it('starts a direct turn on a plan token for the selected account and reads no other credential', async () => {
    fresh();
    const running = turn(host.session());
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the turn' });
    host.daemon.latest?.item(fakeItems.agentMessage('m1', 'done'));
    host.daemon.latest?.complete('completed');
    const outcome = await running;
    expect(outcome.error).toBeUndefined();
    expect(outcome.events).toContainEqual({
      type: 'message',
      text: 'done',
      forkPoint: expect.anything(),
    });
    expect(host.daemon.connects).toEqual([{ mode: 'start', billing: 'plan-token' }]);
    expect(host.daemon.threadParameters).toEqual([expect.objectContaining({ cwd: '/work/app' })]);
    expect(host.daemon.threadParameters[0]).not.toHaveProperty('sandbox');
    expect(host.daemon.turnParameters).toEqual([
      { sandboxPolicy: expect.objectContaining({ type: 'workspaceWrite', networkAccess: false }) },
    ]);
    expect(host.daemon.inputs).toEqual(['write the report']);
    expect(host.credentials.reads.every((reference) => reference === 'vault/plan')).toBe(true);
    expectReleasedOnce();
  });

  it('starts a delegated child on a plan token in the named directory only', async () => {
    fresh();
    const child = host.delegation();
    const running = child.call({ task: 'fix the docs', directory: 'docs' });
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the child turn' });
    host.daemon.latest?.item(fakeItems.fileChange('f1', ['a.md']));
    host.daemon.latest?.complete('completed');
    expect(await running).toMatchObject({ changedFiles: ['a.md'] });
    expect(host.daemon.threadParameters[0]?.cwd).toBe('/work/docs');
    expect(host.daemon.connects).toEqual([{ mode: 'start', billing: 'plan-token' }]);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
    expectReleasedOnce();
  });

  it('never moves a call that waits for its connection onto an API key after the connection is replaced', async () => {
    fresh();
    host.daemon.gates.connect = gate();
    const running = turn(host.session());
    await waitUntil(() => host.daemon.connects.length === 1, { message: 'the connect to park' });
    // While it waits, the host replaces the connection and an API key is what is signed in.
    host.replace();
    host.daemon.identity = { ...host.daemon.identity, billing: 'api-key' };
    host.daemon.gates.connect.resolve();
    expectRefused(await running, 'stale-revision');
    expect(host.daemon.counters.startThreads).toBe(0);
    expect(host.daemon.counters.startTurns).toBe(0);
    expect(host.daemon.connects.map((connect) => connect.billing)).toEqual(['plan-token']);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
    expectReleasedOnce();
  });

  it('holds a delegated child to the same refusal while it waits for its connection', async () => {
    fresh();
    host.daemon.gates.connect = gate();
    const child = host.delegation();
    const running = child.call({ task: 'x', directory: 'app' });
    await waitUntil(() => host.daemon.connects.length === 1, { message: 'the connect to park' });
    host.replace();
    host.daemon.gates.connect.resolve();
    expect(await rejectionOf(running)).toMatchObject({ reason: 'stale-revision' });
    expect(host.daemon.counters.startTurns).toBe(0);
    expectReleasedOnce();
  });

  it('refuses a connection the host revoked before the call began, with no read and no connect', async () => {
    fresh();
    host.revoke();
    expectRefused(await turn(host.session()), 'not-a-member');
    expect(host.credentials.reads).toEqual([]);
    expect(host.daemon.connects).toEqual([]);
  });

  it('refuses a daemon the host now signs in as another account or billing source, connecting nothing', async () => {
    fresh();
    host.daemon.identity = { ...host.daemon.identity, account: 'account-2' };
    expectRefused(await turn(host.session()), 'identity-changed');
    host.daemon.identity = { ...host.daemon.identity, account: 'account-1', billing: 'api-key' };
    expect(
      await rejectionOf(host.delegation().call({ task: 'x', directory: 'app' })),
    ).toMatchObject({ reason: 'identity-changed' });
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
    expectRefused(await turn(host.session()), 'billing-mismatch');
    expectReleasedOnce();
  });

  it('does not create the turn when the connection is replaced while the thread starts', async () => {
    fresh();
    host.daemon.gates.startThread = gate();
    const running = turn(host.session());
    await waitUntil(() => host.daemon.counters.startThreads === 1, { message: 'thread started' });
    host.replace();
    host.daemon.gates.startThread.resolve();
    expectRefused(await running, 'stale-revision');
    expect(host.daemon.counters.startTurnCalls).toBe(0);
    expectReleasedOnce();
  });

  it('stops a turn the host replaced while it was being created, and ends the call refused', async () => {
    fresh();
    host.daemon.gates.startTurn = gate();
    // The parked start has already been admitted, so only the check after it can see the change.
    const running = turn(host.session());
    await waitUntil(() => host.daemon.counters.startTurnCalls === 1, { message: 'turn requested' });
    host.replace();
    host.daemon.gates.startTurn.resolve();
    expectRefused(await running, 'stale-revision');
    expect(host.daemon.counters.interrupts).toBe(1);
    expectReleasedOnce();
  });

  it('records a failed turn start with the host as a code, spends the selection and retries nothing', async () => {
    fresh();
    host.daemon.startTurnFailure = new Error(`provider rejected ${SENTINEL} and ${KEY_SENTINEL}`);
    const bound = host.starts();
    const runner = host.session(bound);
    const failed = await turn(runner);
    expect((failed.error as CodexConnectionRefusedError).failure).toBe('uncertain-completion');
    expect(String(failed.error)).not.toContain(SENTINEL);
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
    expectRefused(await turn(runner, 'again'), 'selection-blocked');
    expect(host.daemon.connects.length).toBe(before);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
  });
});

describe('a leased client', () => {
  it('is closed once however often it is released, and not at all when it ended by itself', async () => {
    fresh();
    const binding = createCodexConnectionBinding(host.bindingOptions());
    const first = await binding.lease();
    if (!first.ok) throw new Error('the first lease was refused');
    await Promise.all([first.lease.release(), first.lease.release()]);
    await first.lease.release();
    expect(host.daemon.counters.closes).toBe(1);
    const second = await binding.lease();
    if (!second.ok) throw new Error('the second lease was refused');
    host.daemon.clients[1]?.drop();
    await second.lease.client.closed;
    await second.lease.release();
    expect(host.daemon.counters.closes).toBe(1);
    expect(second.lease.released).toBe(true);
  });
});

describe('the host epoch the binding was authorized under', () => {
  it('refuses the second send when the epoch changed between two sends', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the first turn' });
    host.daemon.latest?.complete('completed');
    expect(await errorOf(first)).toBeUndefined();
    host.epoch.current = 2;
    const connects = host.daemon.connects.length;
    expectRefused(await turn(runner, 'second'), 'epoch-changed');
    expect(host.daemon.connects.length).toBe(connects);
    expect(host.daemon.counters.startTurns).toBe(1);
  });

  it('does not re-baseline the epoch for each send: a later send is judged against the first', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the first turn' });
    host.daemon.latest?.complete('completed');
    await first;
    host.epoch.current = 2;
    expectRefused(await turn(runner, 'second'), 'epoch-changed');
    // The host going back does not matter either: a sign-out and sign-in is two changes.
    expectRefused(await turn(runner, 'third'), 'epoch-changed');
  });

  it('stops a turn when the epoch moves while it is being created', async () => {
    fresh();
    host.daemon.gates.startTurn = gate();
    const running = turn(host.session());
    await waitUntil(() => host.daemon.counters.startTurnCalls === 1, { message: 'turn requested' });
    host.epoch.current = 2;
    host.daemon.gates.startTurn.resolve();
    expectRefused(await running, 'epoch-changed');
    expect(host.daemon.counters.interrupts).toBe(1);
    expectReleasedOnce();
  });

  it('creates no turn when the epoch moved while the thread started', async () => {
    fresh();
    host.daemon.gates.startThread = gate();
    const running = turn(host.session());
    await waitUntil(() => host.daemon.counters.startThreads === 1, { message: 'thread started' });
    host.epoch.current = 2;
    host.daemon.gates.startThread.resolve();
    expectRefused(await running, 'epoch-changed');
    expect(host.daemon.counters.startTurnCalls).toBe(0);
    expectReleasedOnce();
  });

  it('refuses a call whose epoch moved while its authorization was being read, connecting nothing', async () => {
    fresh();
    let reads = 0;
    // The first read binds the epoch, the second opens the check and the third closes it, after
    // admission has judged.
    const bound = host.starts({ readEpoch: async () => (++reads <= 2 ? 1 : 2) });
    expectRefused(await turn(host.session(bound)), 'epoch-changed');
    expect(host.daemon.connects).toEqual([]);
  });

  it('refuses a turn whose epoch moved before it was admitted, creating no turn', async () => {
    fresh();
    host.daemon.gates.connect = gate();
    const running = turn(host.session());
    await waitUntil(() => host.daemon.connects.length === 1, { message: 'the connect to park' });
    host.epoch.current = 2;
    host.daemon.gates.connect.resolve();
    expectRefused(await running, 'epoch-changed');
    expect(host.daemon.counters.startTurns).toBe(0);
    expectReleasedOnce();
  });

  it('requires the host to supply the epoch', () => {
    fresh();
    const options = host.bindingOptions();
    expect(() =>
      createCodexConnectionBinding({ ...options, readEpoch: undefined as never }),
    ).toThrow(/readEpoch/);
  });

  it('refuses the first send when the epoch moved after the binding was created', async () => {
    fresh();
    const bound = host.starts();
    host.epoch.current = 2;
    expectRefused(await turn(host.session(bound)), 'epoch-changed');
    expect(host.daemon.connects).toEqual([]);
    expect(host.daemon.counters.startTurns).toBe(0);
  });

  it('reads the epoch once, when the binding is created, and never as a later baseline', async () => {
    fresh();
    let reads = 0;
    const binding = createCodexConnectionBinding(
      host.bindingOptions({
        readEpoch: async () => {
          reads += 1;
          return 1;
        },
      }),
    );
    expect(reads).toBe(1);
    // Each check reads it twice more, to compare: the baseline is not read again.
    expect(await binding.check()).toEqual({ ok: true });
    expect(reads).toBe(3);
  });

  it('fails every check closed when the epoch could not be read at creation, and binds no later one', async () => {
    fresh();
    let failing = true;
    const binding = createCodexConnectionBinding(
      host.bindingOptions({
        readEpoch: async () => {
          if (failing) throw new Error('host unavailable');
          return 5;
        },
      }),
    );
    expect(await binding.check()).toEqual({ ok: false, reason: 'authority-unavailable' });
    failing = false;
    expect(await binding.check()).toEqual({ ok: false, reason: 'authority-unavailable' });
    expect(await binding.dispatch(async () => 'created')).toEqual({
      ok: false,
      reason: 'authority-unavailable',
    });
  });
});

describe('the handle the host admits is compared with the connection the binding holds', () => {
  const handleFor = (override: object) => ({
    connectionId: host.connection.id,
    runtime: 'local' as const,
    mode: 'plan' as const,
    billing: 'plan' as const,
    purpose: 'agent-harness' as const,
    reveal: () => undefined,
    ...override,
  });
  const admitting = (override: object) =>
    createCodexConnectionBinding(
      host.bindingOptions({
        admission: {
          admit: async () => ({
            ok: true as const,
            handle: handleFor(override),
            record: {
              outcome: 'admitted' as const,
              reason: 'admitted' as const,
              connectionId: host.connection.id,
              mode: 'plan' as const,
              billing: 'plan' as const,
              workload: 'interactive' as const,
              environment: 'user-installation' as const,
              selectionId: host.bindingOptions().request.selectionId,
            },
          }),
          dispatch: async () => {
            throw new Error('not used');
          },
        },
      }),
    );

  for (const [field, value] of [
    ['connectionId', 'other'],
    ['mode', 'api-key'],
    ['billing', 'api-key'],
    ['purpose', 'model-inference'],
  ] as const) {
    it(`refuses an admission whose handle answers for another ${field}`, async () => {
      fresh();
      expect(await admitting({ [field]: value }).check()).toEqual({
        ok: false,
        reason: 'claim-mismatch',
      });
    });
  }

  it('accepts a handle that names exactly the connection', async () => {
    fresh();
    expect(await admitting({}).check()).toEqual({ ok: true });
  });
});

describe('public input is validated at the boundary', () => {
  const base = () => host.bindingOptions();
  const refuse = (options: unknown) => () => createCodexConnectionBinding(options as never);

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
    const bound = host.starts({ connection, request });
    // Mutations after creation change nothing the call judges.
    (connection as { revision: number }).revision = 99;
    (request as { selectionId: string }).selectionId = 'someone-elses';
    const running = turn(host.session(bound));
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the turn' });
    host.daemon.latest?.complete('completed');
    expect(await errorOf(running)).toBeUndefined();
  });
});
