import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { startCodexRun } from './bound-codex-run.ts';
import { KEY_SENTINEL, SENTINEL, gate, hostFixture } from './bound-codex.test-support.ts';
import { createCodexConnectionBinding } from './codex-connection-binding.ts';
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

/** Every client the host connected is gone, and none was closed twice. */
function expectReleased(): void {
  expect(host.daemon.clients.length).toBe(host.daemon.connects.length);
  for (const client of host.daemon.clients) {
    expect(client.ended).toBe(true);
    expect(client.closes).toBeLessThanOrEqual(1);
  }
  expect(host.daemon.lifecycle.liveConnections).toBe(0);
}

async function pendingApproval(run: { started: Promise<unknown> }) {
  host.approval.gate = gate();
  const started = (await run.started) as { threadId: string; turnId: string };
  const answer = host.daemon.askCommand({ ...started, command: 'rm -rf build' });
  await waitUntil(() => host.approvals.length === 1, { message: 'the approval to be asked' });
  return { started, answer, release: host.approval.gate };
}

describe('AC2: approvals, cancellation and exit', () => {
  it('names the account, revision, child and turn in an approval, and carries no credential', async () => {
    fresh();
    const run = session().send('x');
    const { started, answer, release } = await pendingApproval(run);
    release.resolve();
    expect(await answer).toBe('accept');
    expect(host.approvals).toEqual([
      {
        account: 'account-1',
        connectionId: 'codex-plan',
        revision: 1,
        childId: run.id,
        threadId: started.threadId,
        turnId: started.turnId,
        requestId: '7',
        action: 'command',
        command: 'rm -rf build',
      },
    ]);
    expect(JSON.stringify(host.approvals)).not.toContain(SENTINEL);
    host.daemon.latest?.complete('completed');
    await run.settled;
    expectReleased();
  });

  it('declines an approval for another turn or thread, and asks nobody', async () => {
    fresh();
    const run = session().send('x');
    const started = (await run.started) as { threadId: string; turnId: string };
    expect(
      await host.daemon.askCommand({ threadId: started.threadId, turnId: 'turn-elsewhere' }),
    ).toBe('decline');
    expect(
      await host.daemon.askCommand({ threadId: 'thread-elsewhere', turnId: started.turnId }),
    ).toBe('decline');
    expect(host.approvals).toEqual([]);
    host.daemon.latest?.complete('completed');
    await run.settled;
    // Once the run is over its route is gone: the same ids ask nobody.
    expect(await host.daemon.askCommand({ ...started }, 9)).toBe('decline');
    expect(host.approvals).toEqual([]);
  });

  it('declines an approval a person answered after the connection was replaced, and stops the turn', async () => {
    fresh();
    const run = session().send('x');
    const { answer, release } = await pendingApproval(run);
    host.replace();
    release.resolve();
    expect(await answer).toBe('decline');
    expect(await run.settled).toMatchObject({
      status: 'refused',
      reason: 'stale-revision',
    });
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
    expectReleased();
  });

  it('declines an approval answered after the run was cancelled', async () => {
    fresh();
    const run = session().send('x');
    const { answer, release } = await pendingApproval(run);
    await run.cancel();
    release.resolve();
    expect(await answer).toBe('decline');
    expect(await run.settled).toMatchObject({ status: 'cancelled' });
  });

  it('declines when the host approver throws or answers something that is no decision', async () => {
    fresh();
    const throwing = session({
      approve: async () => {
        throw new Error(`reviewer failed with ${SENTINEL}`);
      },
    }).send('x');
    const started = (await throwing.started) as { threadId: string; turnId: string };
    expect(await host.daemon.askCommand(started)).toBe('decline');
    host.daemon.latest?.complete('completed');
    await throwing.settled;
    const odd = session({ approve: async () => 'maybe' }).send('y');
    const next = (await odd.started) as { threadId: string; turnId: string };
    expect(await host.daemon.askCommand(next, 8)).toBe('decline');
    host.daemon.latest?.complete('completed');
    await odd.settled;
  });

  it('asks a pending approval once on its original turn after a reconnect, and answers both asks', async () => {
    fresh();
    const direct = session();
    const run = direct.send('x');
    const { started, answer, release } = await pendingApproval(run);
    host.daemon.clients[0]?.drop();
    await run.lost;
    expect(await run.reconnect()).toBe('resumed');
    expect(host.daemon.connects.map((connect) => connect.mode)).toEqual(['start', 'reattach']);
    expect(host.daemon.counters.resumes).toBe(1);
    // The daemon asks again for whoever resumed the thread: the first answer is shared.
    const again = host.daemon.askCommand({ ...started, command: 'rm -rf build' });
    // A request on another turn of the thread is not this run's and asks nobody.
    expect(
      await host.daemon.askCommand({ threadId: started.threadId, turnId: 'turn-other' }, 11),
    ).toBe('decline');
    release.resolve();
    expect(await answer).toBe('accept');
    expect(await again).toBe('accept');
    expect(host.approvals.length).toBe(1);
    host.daemon.latest?.item(fakeItems.agentMessage('m', 'after'));
    host.daemon.latest?.complete('completed');
    expect(await run.settled).toMatchObject({ status: 'completed', message: 'after' });
    expect(host.daemon.turnsRegistry.active()).toEqual([]);
    expectReleased();
  });

  it('refuses to reconnect a run whose connection was replaced while it was away, connecting nothing', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    // Let the run finish its own check of the turn it just created, before anything changes.
    await quietFor(20);
    host.daemon.clients[0]?.drop();
    await run.lost;
    host.replace();
    expect(await run.reconnect()).toBe('refused');
    expect(await run.settled).toEqual({ status: 'refused', reason: 'stale-revision' });
    expect(host.daemon.connects.length).toBe(1);
    // The abandoned turn does not block the host from starting again.
    expect(host.daemon.turnsRegistry.active()).toEqual([]);
    expectReleased();
  });

  it('refuses to reconnect onto a daemon that now signs in as another account', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    host.daemon.clients[0]?.drop();
    await run.lost;
    host.daemon.identity = { ...host.daemon.identity, account: 'account-2' };
    expect(await run.reconnect()).toBe('refused');
    expect(await run.settled).toEqual({ status: 'refused', reason: 'identity-changed' });
    expect(host.daemon.connects.length).toBe(1);
    expect(host.daemon.turnsRegistry.active()).toEqual([]);
  });

  it('ends a run as not resumable when the daemon no longer has its turn', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    host.daemon.clients[0]?.drop();
    await run.lost;
    host.daemon.latest?.complete('completed');
    expect(await run.reconnect()).toBe('ended');
    expect(await run.settled).toMatchObject({ status: 'ended', reason: 'not-resumable' });
    expectReleased();
  });

  it('is not failed by an error the lost client reports after the run was rejoined', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    const lateFailure = host.daemon.clients[0]?.dropQuietly();
    await run.lost;
    expect(await run.reconnect()).toBe('resumed');
    // The old stream now reports a failure that is not a loss. It belongs to the old attempt.
    lateFailure?.(new Error('stale stream failure'));
    host.daemon.latest?.item(fakeItems.agentMessage('m', 'still going'));
    host.daemon.latest?.complete('completed');
    expect(await run.settled).toMatchObject({ status: 'completed', message: 'still going' });
    expectReleased();
  });

  it('reconnects only a lost run, and only once', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    expect(await run.reconnect()).toBe('not-lost');
    host.daemon.clients[0]?.drop();
    await run.lost;
    const first = run.reconnect();
    expect(await run.reconnect()).toBe('not-lost');
    expect(await first).toBe('resumed');
    host.daemon.latest?.complete('completed');
    await run.settled;
    expectReleased();
  });

  it('settles a lost run cancelled, without reaching a daemon it no longer holds', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    host.daemon.clients[0]?.drop();
    await run.lost;
    await run.cancel();
    expect(await run.settled).toMatchObject({ status: 'cancelled' });
    expect(host.daemon.counters.interrupts).toBe(0);
    expect(host.daemon.connects.length).toBe(1);
    expect(host.daemon.turnsRegistry.active()).toEqual([]);
  });

  it('fails a delegated child at once when its process exits, releases once and frees the host to start again', async () => {
    fresh();
    const delegated = children();
    const run = delegated.start({ task: 'x', directory: 'app' });
    await run.started;
    host.daemon.clients[0]?.drop();
    expect(await run.settled).toMatchObject({ status: 'failed', code: 'runtime-unavailable' });
    expect(host.daemon.turnsRegistry.active()).toEqual([]);
    // Nothing blocks a new start: the lifecycle does not refuse with turns-active.
    const next = delegated.start({ task: 'again', directory: 'app' });
    await next.started;
    expect(host.daemon.connects.map((connect) => connect.mode)).toEqual(['start', 'start']);
    host.daemon.latest?.complete('completed');
    const nextOutcome = await next.settled;
    expect(nextOutcome.status).toBe('completed');
    expectReleased();
  });

  it('ends a direct run as disconnected when the host disconnects, without closing its client twice', async () => {
    fresh();
    const run = session().send('x');
    await run.started;
    await host.daemon.lifecycle.disconnect(async () => undefined);
    expect(await run.settled).toMatchObject({ status: 'ended', reason: 'disconnected' });
    expect(host.daemon.counters.closes).toBe(1);
    expectReleased();
  });

  it('settles once and closes once however many paths cancel and complete the run', async () => {
    fresh();
    const controller = new AbortController();
    const run = children().start({ task: 'x', directory: 'app', signal: controller.signal });
    await run.started;
    const settledOutcomes: unknown[] = [];
    void run.settled.then((outcome) => settledOutcomes.push(outcome));
    controller.abort();
    await Promise.all([run.cancel(), run.cancel()]);
    host.daemon.latest?.complete('interrupted');
    host.daemon.latest?.complete('interrupted');
    host.daemon.latest?.complete('completed');
    await run.cancel();
    expect(await run.settled).toMatchObject({ status: 'cancelled' });
    await waitUntil(() => settledOutcomes.length === 1, { message: 'the outcome to be delivered' });
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.daemon.counters.closes).toBe(1);
    expectReleased();
  });

  it('runs its settlement hook once, however many paths end the run', async () => {
    fresh();
    let settlements = 0;
    const run = startCodexRun({
      id: 'child-1',
      binding: createCodexConnectionBinding(host.bindingOptions()),
      input: 'x',
      thread: { parameters: { cwd: '/work/app' } },
      recoverable: false,
      approve: host.approve,
      onSettled: () => {
        settlements += 1;
      },
    });
    await run.started;
    await Promise.all([run.cancel(), run.cancel()]);
    host.daemon.latest?.complete('completed');
    await run.cancel();
    expect(await run.settled).toMatchObject({ status: 'cancelled' });
    expect(settlements).toBe(1);
  });

  it('ends a run that completes while cancel is waiting as completed, and delivers one outcome', async () => {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    const waiting = gate();
    const run = session({ interruptTimer: () => waiting.promise }).send('x');
    await run.started;
    const cancelling = run.cancel();
    await waitUntil(() => host.daemon.counters.interrupts === 1, { message: 'interrupt sent' });
    host.daemon.latest?.complete('completed');
    const outcome = await run.settled;
    expect(outcome.status).toBe('completed');
    waiting.resolve();
    await cancelling;
    expect(await run.settled).toBe(outcome);
    expectReleased();
  });

  it('bounds the wait for an interrupt nobody answers, then settles cancelled and closes the client', async () => {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    const waiting = gate();
    const run = children({ interruptTimer: () => waiting.promise }).start({
      task: 'y',
      directory: 'docs',
    });
    await run.started;
    const cancelling = run.cancel();
    await waitUntil(() => host.daemon.counters.interrupts === 1, { message: 'interrupt sent' });
    let done = false;
    void cancelling.then(() => (done = true));
    // Nobody answers the interrupt and the bound has not elapsed, so the cancel is still waiting.
    await quietFor(20);
    expect(done).toBe(false);
    waiting.resolve();
    await cancelling;
    expect(await run.settled).toMatchObject({ status: 'cancelled' });
    expect(host.daemon.counters.closes).toBe(1);
    expectReleased();
  });

  it('cancels before the connection arrives, releasing the late client once and starting no thread', async () => {
    fresh();
    host.daemon.gates.connect = gate();
    const run = session().send('x');
    await waitUntil(() => host.daemon.connects.length === 1, { message: 'the connect to park' });
    await run.cancel();
    expect(await run.settled).toEqual({ status: 'cancelled' });
    host.daemon.gates.connect.resolve();
    await waitUntil(() => host.daemon.counters.closes === 1, {
      message: 'the late client to close',
    });
    expect(host.daemon.counters.startThreads).toBe(0);
    expectReleased();
  });

  it('starts nothing for a run cancelled before it began', async () => {
    fresh();
    const controller = new AbortController();
    controller.abort();
    const run = children().start({ task: 'x', directory: 'app', signal: controller.signal });
    expect(await run.settled).toEqual({ status: 'cancelled' });
    expect(host.daemon.connects).toEqual([]);
    expect(host.credentials.reads).toEqual([]);
  });

  it('reports one item once when it is delivered twice, and never output', async () => {
    fresh();
    const seen: string[] = [];
    const run = session({ onItem: (item: { id: string }) => seen.push(item.id) }).send('x');
    await run.started;
    for (let delivery = 0; delivery < 3; delivery += 1) {
      host.daemon.latest?.item(fakeItems.agentMessage('m1', 'once'));
    }
    host.daemon.latest?.complete('completed');
    const outcome = await run.settled;
    expect(outcome).toMatchObject({ status: 'completed', message: 'once' });
    if (outcome.status === 'completed') expect(outcome.items.length).toBe(1);
    expect(seen).toEqual(['m1']);
  });

  it('survives a listener that throws', async () => {
    fresh();
    const run = session({
      onItem: () => {
        throw new Error('listener failed');
      },
    }).send('x');
    await run.started;
    host.daemon.latest?.item(fakeItems.agentMessage('m1', 'fine'));
    host.daemon.latest?.complete('completed');
    const outcome = await run.settled;
    expect(outcome.status).toBe('completed');
  });

  it('maps a rejected credential to reauthorize and a failed turn to an uncertain completion, with no message', async () => {
    fresh();
    const rejected = session().send('x');
    await rejected.started;
    host.daemon.latest?.complete('failed', {
      message: `bad key ${KEY_SENTINEL}`,
      codexErrorInfo: 'unauthorized',
    });
    const first = await rejected.settled;
    expect(first).toMatchObject({ status: 'failed', code: 'reauthorize' });
    const failed = children().start({ task: 'y', directory: 'app' });
    await failed.started;
    host.daemon.latest?.complete('failed', { message: `boom ${SENTINEL}`, codexErrorInfo: null });
    const second = await failed.settled;
    expect(second).toMatchObject({ status: 'failed', code: 'uncertain-completion' });
    expect(JSON.stringify([first, second])).not.toContain(KEY_SENTINEL);
    expect(JSON.stringify([first, second])).not.toContain(SENTINEL);
  });

  it('refuses a run on a thread another run still owns, so approvals cannot cross, and releases it once', async () => {
    fresh();
    host.daemon.fixedThreadId = 'thread-shared';
    const delegated = children();
    const first = delegated.start({ task: 'x', directory: 'app' });
    await first.started;
    const second = delegated.start({ task: 'y', directory: 'docs' });
    expect(await second.settled).toEqual({ status: 'refused', reason: 'thread-busy' });
    expect(host.daemon.counters.startTurns).toBe(1);
    host.daemon.latest?.complete('completed');
    const firstOutcome = await first.settled;
    expect(firstOutcome.status).toBe('completed');
    expectReleased();
  });
});
