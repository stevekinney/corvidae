import { describe, expect, test } from 'bun:test';

import { createDeferred } from './fixtures/deferred.ts';
import { createFixtureTransport } from './fixtures/fixture-transport.ts';
import { ManualClock } from './fixtures/manual-clock.ts';
import { createScriptedSubscription } from './fixtures/scripted-sources.ts';
import { closed as closedPhase, recordOf } from './session-record.test-support.ts';
import { deriveSessionFate } from './session-record.ts';
import type { AbortSignalLike, SessionClosedSummary } from './session-types.ts';
import {
  SESSION_ID,
  createHarness,
  flush,
  startAndAttach,
  type HarnessOptions,
} from './session.test-support.ts';
import { Session } from './session.ts';

const CANARY = 'sk-canary-abort-reason-7c1d';

/**
 * A signal a test controls. It counts how often its `reason` is read, so a session that read it
 * could be caught, and it can ignore `removeEventListener` as a stubborn implementation would.
 */
class FakeSignal implements AbortSignalLike {
  aborted = false;
  reasonReads = 0;
  readonly listeners = new Set<() => void>();
  readonly #stubborn: boolean;

  constructor(options: { readonly stubborn?: boolean; readonly aborted?: boolean } = {}) {
    this.#stubborn = options.stubborn === true;
    this.aborted = options.aborted === true;
  }

  get reason(): string {
    this.reasonReads += 1;
    return CANARY;
  }

  addEventListener(_type: 'abort', listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'abort', listener: () => void): void {
    if (!this.#stubborn) this.listeners.delete(listener);
  }

  abort(): void {
    this.aborted = true;
    for (const listener of this.listeners) listener();
  }
}

function aborting(options: HarnessOptions = {}, signal = new FakeSignal()) {
  const harness = createHarness({ ...options, declared: { ...options.declared, signal } });
  return { harness, signal };
}

function fateOf(summary: SessionClosedSummary) {
  return deriveSessionFate(
    recordOf(SESSION_ID, {
      closed: closedPhase({
        cause: summary.cause,
        process: summary.process,
        cleanup: summary.cleanup,
        drain: summary.drain,
        quarantined: summary.quarantined,
      }),
    }),
  );
}

describe('aborting follows the stop path', () => {
  test('a running session is revoked, cleaned up once and closed with the cause aborted', async () => {
    const { harness, signal } = aborting();
    await startAndAttach(harness);
    signal.abort();
    expect(harness.session.snapshot.connection).toEqual({ kind: 'revoked', generation: 1 });
    const summary = await harness.session.closed;
    expect(summary).toMatchObject({ cause: 'aborted', cleanup: 'complete', quarantined: false });
    expect(harness.recorder.ofType('attachmentRevoked')).toEqual([
      { type: 'attachmentRevoked', generation: 1, cause: 'aborted' },
    ]);
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['start', 'cleanup']);
    expect(fateOf(summary)).toEqual({ state: 'killed-by-cleanup', cause: 'aborted' });
    expect(harness.clock.pendingTimers).toBe(0);
  });

  test('its events match the ones a host stop produces, apart from the cause', async () => {
    const stopped = createHarness();
    await startAndAttach(stopped);
    await stopped.session.stop();
    const { harness, signal } = aborting();
    await startAndAttach(harness);
    signal.abort();
    await harness.session.closed;
    expect(harness.recorder.types).toEqual(stopped.recorder.types);
    expect(harness.backend?.calls).toEqual(stopped.backend?.calls ?? []);
  });

  test('a real AbortSignal is accepted, and its reason is never read or stored', async () => {
    const controller = new AbortController();
    const harness = createHarness({ declared: { signal: controller.signal } });
    await startAndAttach(harness);
    controller.abort(new Error(CANARY));
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('aborted');
    expect(JSON.stringify([summary, harness.recorder.events])).not.toContain(CANARY);
  });

  test('a fake signal whose reason throws or leaks is never asked for it', async () => {
    const { harness, signal } = aborting();
    await startAndAttach(harness);
    signal.abort();
    const summary = await harness.session.closed;
    expect(signal.reasonReads).toBe(0);
    expect(JSON.stringify([summary, harness.recorder.events])).not.toContain(CANARY);
  });

  test('during a natural drain it hurries the close as a stop would, and the cause stays the exit', async () => {
    const subscription = createScriptedSubscription('pty');
    const { harness, signal } = aborting({ sources: [subscription.source] });
    await startAndAttach(harness);
    subscription.push(new Uint8Array(4));
    harness.session.reportProcessExit(0, null);
    expect(harness.session.snapshot.closed).toBe(false);
    signal.abort();
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('process-exit');
    expect(summary.drain).toEqual({ state: 'truncated', unavailableBytes: 4 });
  });
});

describe('the abort interleaving matrix', () => {
  test('before start: no process runs and the fate is failed-to-start', async () => {
    const { harness, signal } = aborting();
    signal.abort();
    await harness.session.start();
    const summary = await harness.session.closed;
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['cleanup']);
    expect(summary).toMatchObject({
      cause: 'aborted',
      process: { kind: 'failed', reason: 'closed-during-startup' },
    });
    expect(fateOf(summary)).toEqual({ state: 'failed-to-start', reason: 'closed-during-startup' });
  });

  test('a start after the close has finished changes nothing, though the backend was released', async () => {
    const { harness, signal } = aborting();
    signal.abort();
    await harness.session.closed;
    expect(harness.session.holdsBackend).toBe(false);
    const before = harness.session.snapshot;
    const calls = harness.backend?.calls.length;
    const timers = harness.clock.pendingTimers;
    await harness.session.start();
    expect(harness.session.snapshot).toEqual(before);
    expect(harness.backend?.calls.length).toBe(calls);
    expect(harness.clock.pendingTimers).toBe(timers);
  });

  test('during start(): the late start is cleaned up, and the process never runs', async () => {
    const start = createDeferred<void>();
    const { harness, signal } = aborting({ backend: { start: () => start.promise } });
    await startAndAttach(harness);
    signal.abort();
    expect(harness.session.snapshot.process).toEqual({
      kind: 'failed',
      reason: 'closed-during-startup',
    });
    start.resolve();
    const summary = await harness.session.closed;
    expect(summary).toMatchObject({
      cause: 'aborted',
      process: { kind: 'failed', reason: 'closed-during-startup' },
    });
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['start', 'cleanup']);
    expect(fateOf(summary)).toEqual({ state: 'failed-to-start', reason: 'closed-during-startup' });
  });

  test('during cleanup: the cause that began the close stands and cleanup runs once', async () => {
    const cleanup = createDeferred<'complete'>();
    const { harness, signal } = aborting({ backend: { cleanup: () => cleanup.promise } });
    await startAndAttach(harness);
    void harness.session.stop();
    await flush();
    expect(harness.session.snapshot.cleanup).toEqual({ kind: 'running' });
    signal.abort();
    cleanup.resolve('complete');
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('host-stop');
    expect(harness.backend?.calls.filter((call) => call.call === 'cleanup')).toHaveLength(1);
    expect(harness.recorder.ofType('attachmentRevoked')).toHaveLength(1);
  });

  test('after close: nothing happens, and the session stops listening', async () => {
    const { harness, signal } = aborting();
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(signal.listeners.size).toBe(0);
    const events = harness.recorder.events.length;
    signal.abort();
    await flush();
    expect(harness.recorder.events).toHaveLength(events);
    expect(await harness.session.closed).toBe(summary);
    expect(summary.cause).toBe('host-stop');
  });

  test('a repeated abort closes once, even through a signal that ignores removeEventListener', async () => {
    const { harness, signal } = aborting({}, new FakeSignal({ stubborn: true }));
    await startAndAttach(harness);
    signal.abort();
    signal.abort();
    signal.abort();
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('aborted');
    expect(harness.recorder.ofType('sessionClosed')).toHaveLength(1);
    expect(harness.recorder.ofType('attachmentRevoked')).toHaveLength(1);
    expect(harness.backend?.calls.filter((call) => call.call === 'cleanup')).toHaveLength(1);
  });

  test('a repeated abort of a real signal is one close', async () => {
    const controller = new AbortController();
    const harness = createHarness({ declared: { signal: controller.signal } });
    await startAndAttach(harness);
    controller.abort();
    controller.abort();
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('aborted');
    expect(harness.recorder.ofType('sessionClosed')).toHaveLength(1);
  });

  test('a signal already aborted at construction: the session closes before it starts', async () => {
    const signal = new FakeSignal({ aborted: true });
    const harness = createHarness({ declared: { signal } });
    expect(signal.listeners.size).toBe(0);
    const summary = await harness.session.closed;
    expect(summary).toMatchObject({
      cause: 'aborted',
      process: { kind: 'failed', reason: 'closed-during-startup' },
    });
    await harness.session.start();
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['cleanup']);
    expect(
      harness.session.attach({
        requestedMode: 'interactive',
        grant: 'interactive',
        listener: harness.recorder.listener,
      }),
    ).toEqual({ accepted: false, reason: 'session-closed' });
    expect(harness.stream.cancelCount).toBe(1);
    expect(signal.reasonReads).toBe(0);
    expect(fateOf(summary)).toEqual({ state: 'failed-to-start', reason: 'closed-during-startup' });
  });

  test('an already aborted real signal behaves the same', async () => {
    const controller = new AbortController();
    controller.abort(new Error(CANARY));
    const harness = createHarness({ declared: { signal: controller.signal } });
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('aborted');
    expect(JSON.stringify(summary)).not.toContain(CANARY);
  });

  test('a session with no process closes the same way', async () => {
    const { harness, signal } = aborting({ backend: false });
    await startAndAttach(harness);
    signal.abort();
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('aborted');
  });
});

describe('what the session accepts as a signal', () => {
  test.each([
    ['an empty object', {}],
    ['a signal with no listener methods', { aborted: false }],
    [
      'a signal whose aborted is not a boolean',
      { aborted: 'no', addEventListener() {}, removeEventListener() {} },
    ],
    ['null', null],
    ['a string', 'signal'],
  ])('%s is refused before anything is built', (_name, signal) => {
    expect(
      () =>
        new Session({
          sessionId: SESSION_ID,
          profile: { profileId: 'shell' },
          dimensions: { columns: 80, rows: 24 },
          clock: new ManualClock(),
          sources: [],
          signal: signal as unknown as AbortSignalLike,
        }),
    ).toThrow(TypeError);
  });
});

describe('over the wire', () => {
  test('an abort reaches the client as the cleanup result and a normal close, with no new message', async () => {
    const aborted = aborting();
    const stopped = createHarness();
    const wires = [];
    for (const [harness, end] of [
      [aborted.harness, () => aborted.signal.abort()],
      [stopped, () => void stopped.session.stop()],
    ] as const) {
      const transport = createFixtureTransport({ session: harness.session });
      void harness.session.start();
      await flush();
      transport.connect();
      end();
      await harness.session.closed;
      await flush();
      transport.pump();
      wires.push(transport);
    }
    const [abortWire, stopWire] = wires;
    expect(abortWire?.received.map((message) => message.kind)).toEqual([
      'capabilities',
      'cleanup-result',
    ]);
    expect(abortWire?.closeCodes).toEqual([1000]);
    expect(abortWire?.received.map((message) => message.kind)).toEqual(
      stopWire?.received.map((message) => message.kind) ?? [],
    );
    expect(abortWire?.closeCodes).toEqual(stopWire?.closeCodes ?? []);
    expect(abortWire?.failures).toEqual([]);
  });
});
