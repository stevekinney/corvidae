/**
 * Deterministic interleavings for the gaps between a run's awaits: each parks the fake daemon at a
 * barrier, changes the host's records or ends the run, and opens the barrier.
 */
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { gate, hostFixture } from './bound-codex.test-support.ts';
import { createCodexConnectionBinding } from './codex-connection-binding.ts';
import { createBoundCodexChildRun } from './create-bound-codex-child-run.ts';
import { createBoundCodexSession } from './create-bound-codex-session.ts';

let host = hostFixture();
afterEach(() => host.daemon.dispose());
const fresh = () => {
  host.daemon.dispose();
  host = hostFixture();
};

const session = (extra: Record<string, unknown> = {}) =>
  createBoundCodexSession({
    ...host.bindingOptions(),
    directory: '/work/app',
    approve: host.approve,
    ...extra,
  });

function expectReleased(): void {
  expect(host.daemon.clients.length).toBe(host.daemon.connects.length);
  for (const client of host.daemon.clients) {
    expect(client.ended).toBe(true);
    expect(client.closes).toBeLessThanOrEqual(1);
  }
  expect(host.daemon.lifecycle.liveConnections).toBe(0);
}

/** Parks a run at the point its turn is being created, after admission has judged it. */
async function parkedStart() {
  host.daemon.gates.startTurn = gate();
  const run = session().send('x');
  await waitUntil(() => host.daemon.counters.startThreads === 1, { message: 'thread started' });
  await waitUntil(() => host.credentials.reads.length >= 2, { message: 'admitted for the turn' });
  return run;
}

describe('a run that ends while its turn is being created', () => {
  it('records no failure for a cancel, and stops the turn that arrives late', async () => {
    fresh();
    const run = await parkedStart();
    const cancelling = run.cancel();
    host.daemon.gates.startTurn?.resolve();
    await cancelling;
    expect(await run.settled).toMatchObject({ status: 'cancelled' });
    // A plain cancel is not a provider failure: nothing spends the host's selection.
    expect(host.failures.reports).toEqual([]);
    // The turn the daemon created after the cancel is stopped while a client still exists.
    expect(host.daemon.counters.startTurns).toBe(1);
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.daemon.turnsRegistry.active()).toEqual([]);
    expectReleased();
  });

  it('records no failure when the host disconnects, and ends the run as unavailable', async () => {
    fresh();
    const run = await parkedStart();
    await host.daemon.lifecycle.disconnect(async () => undefined);
    host.daemon.gates.startTurn?.resolve();
    expect(await run.settled).toMatchObject({ status: 'failed', code: 'runtime-unavailable' });
    expect(host.failures.reports).toEqual([]);
    expect(host.daemon.counters.startTurns).toBe(0);
    expectReleased();
  });

  it('ends a run whose client is lost before it has a turn, instead of waiting for a reconnect', async () => {
    fresh();
    host.daemon.gates.startThread = gate();
    const run = session().send('x');
    await waitUntil(() => host.daemon.counters.startThreads === 1, { message: 'thread started' });
    host.daemon.clients[0]?.drop();
    expect(await run.settled).toMatchObject({ status: 'failed', code: 'runtime-unavailable' });
    expect(await run.reconnect()).toBe('not-lost');
    host.daemon.gates.startThread.resolve();
    expectReleased();
  });

  it('starts nothing for a child whose signal was already aborted', async () => {
    fresh();
    const controller = new AbortController();
    controller.abort();
    const children = createBoundCodexChildRun({
      ...host.bindingOptions(),
      directories: { app: '/work/app' },
      approve: host.approve,
    });
    const run = children.start({ task: 'x', directory: 'app', signal: controller.signal });
    expect(await run.settled).toEqual({ status: 'cancelled' });
    await quietFor(20);
    expect(host.credentials.reads).toEqual([]);
    expect(host.daemon.connects).toEqual([]);
    // Its directory was never held.
    const next = children.start({ task: 'y', directory: 'app' });
    await next.started;
    host.daemon.latest?.complete('completed');
    const nextOutcome = await next.settled;
    expect(nextOutcome.status).toBe('completed');
  });
});

describe('two lost sessions on one runtime', () => {
  it('lets each rejoin only its own turn, through its own authorization', async () => {
    fresh();
    const first = session().send('a');
    const second = createBoundCodexSession({
      ...host.bindingOptions(),
      directory: '/work/docs',
      approve: host.approve,
    }).send('b');
    await Promise.all([first.started, second.started]);
    await quietFor(20);
    const [turnA, turnB] = [...host.daemon.turns.values()];
    for (const client of host.daemon.clients) client.drop();
    await Promise.all([first.lost, second.lost]);
    expect(await first.reconnect()).toBe('resumed');
    // Rejoining A's turn did not touch B's, which is still waiting for its owner.
    expect(host.daemon.counters.resumes).toBe(1);
    expect(host.daemon.turnsRegistry.active()).toHaveLength(2);
    expect(await second.reconnect()).toBe('resumed');
    expect(host.daemon.counters.resumes).toBe(2);
    turnA?.complete('completed');
    turnB?.complete('completed');
    const outcomes = await Promise.all([first.settled, second.settled]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['completed', 'completed']);
    expectReleased();
  });

  it('does not rejoin a second turn through the first run when the second was replaced', async () => {
    fresh();
    const first = session().send('a');
    const second = createBoundCodexSession({
      ...host.bindingOptions(),
      directory: '/work/docs',
      approve: host.approve,
    }).send('b');
    await Promise.all([first.started, second.started]);
    await quietFor(20);
    for (const client of host.daemon.clients) client.drop();
    await Promise.all([first.lost, second.lost]);
    host.replace();
    expect(await first.reconnect()).toBe('refused');
    expect(await second.reconnect()).toBe('refused');
    expect(host.daemon.counters.resumes).toBe(0);
  });
});

describe('a reconnect', () => {
  it('stops the turn it rejoined when the connection was replaced while it connected', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    await quietFor(20);
    host.daemon.clients[0]?.drop();
    await run.lost;
    host.daemon.gates.connect = gate();
    const reconnecting = run.reconnect();
    await waitUntil(() => host.daemon.connects.length === 2, { message: 'the reattach to park' });
    host.replace();
    host.daemon.gates.connect.resolve();
    expect(await reconnecting).toBe('refused');
    expect(await run.settled).toMatchObject({ status: 'refused', reason: 'stale-revision' });
    expect(host.daemon.counters.interrupts).toBe(1);
    expectReleased();
  });
});

describe('the binding compares the handle it was given with the claim', () => {
  it('refuses an admission that answers for another connection, mode or purpose', async () => {
    fresh();
    const real = host.bindingOptions();
    const wrongHandles = [
      { connectionId: 'other' },
      { mode: 'api-key' as const },
      { billing: 'api-key' as const },
    ];
    for (const wrong of wrongHandles) {
      const binding = createCodexConnectionBinding({
        ...real,
        admission: {
          admit: async () => ({
            ok: true,
            handle: {
              connectionId: host.connection.id,
              runtime: 'local',
              mode: 'plan',
              billing: 'plan',
              purpose: 'agent-harness',
              reveal: () => undefined,
              ...wrong,
            },
            record: {
              outcome: 'admitted',
              reason: 'admitted',
              connectionId: host.connection.id,
              mode: 'plan',
              billing: 'plan',
              workload: 'interactive',
              environment: 'user-installation',
              selectionId: real.request.selectionId,
            },
          }),
          dispatch: async () => {
            throw new Error('not used');
          },
        },
      });
      expect(await binding.check()).toEqual({ ok: false, reason: 'claim-mismatch' });
    }
  });
});
