import { describe, expect, test } from 'bun:test';

import { createDeferred } from './fixtures/deferred.ts';
import { ManualClock } from './fixtures/manual-clock.ts';
import { createScriptedBackend } from './fixtures/scripted-backend.ts';
import { createScriptedStream, createScriptedSubscription } from './fixtures/scripted-sources.ts';
import { ResourceDeclarationError } from './resource-declaration.ts';
import type { BackendUsage, ResourceLimits } from './resource-limits.ts';
import { MAXIMUM_TIMER_DELAY_MILLISECONDS, type SessionClock } from './session-clock.ts';
import { closed as closedPhase, recordOf } from './session-record.test-support.ts';
import { deriveSessionFate } from './session-record.ts';
import type { CloseCause, SessionClosedSummary } from './session-types.ts';
import {
  SESSION_ID,
  createHarness,
  flush,
  startAndAttach,
  type HarnessOptions,
} from './session.test-support.ts';
import { Session } from './session.ts';

const WALL_CLOCK = 1_000;
const OUTPUT_BYTES = 10;

function bytesOf(length: number): Uint8Array {
  return new Uint8Array(length).fill(0x61);
}

/** A session reading one borrowed subscription, so a test delivers bytes synchronously and in order. */
function limited(limits: ResourceLimits, options: HarnessOptions = {}) {
  const subscription = createScriptedSubscription('pty');
  const harness = createHarness({
    sources: [subscription.source],
    declared: { limits },
    ...options,
  });
  return { harness, subscription };
}

function deliveredBytes(harness: ReturnType<typeof createHarness>): number[] {
  return harness.recorder.ofType('output').map((event) => event.bytes.length);
}

/** What the record would say became of the session, built from its summary the way the recorder builds it. */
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

describe('the wall-clock limit', () => {
  test('counts from the session start on the injected clock, not from construction', async () => {
    const { harness } = limited({ wallClockMilliseconds: WALL_CLOCK });
    harness.clock.advance(400);
    const attachment = await startAndAttach(harness);
    harness.clock.advance(WALL_CLOCK - 1);
    expect(harness.session.snapshot.closed).toBe(false);
    expect(attachment.generation).toBe(1);
    harness.clock.advance(1);
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('deadline-exceeded');
    expect(summary.usage.wallClockMilliseconds).toBe(WALL_CLOCK);
    expect(harness.recorder.ofType('attachmentRevoked')).toEqual([
      { type: 'attachmentRevoked', generation: 1, cause: 'deadline-exceeded' },
    ]);
    expect(harness.clock.pendingTimers).toBe(0);
  });

  test('follows the stop path: the process is cleaned up once and the summary says why', async () => {
    const { harness } = limited({ wallClockMilliseconds: WALL_CLOCK });
    await startAndAttach(harness);
    harness.clock.advance(WALL_CLOCK);
    const summary = await harness.session.closed;
    expect(summary).toMatchObject({ cause: 'deadline-exceeded', cleanup: 'complete' });
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['start', 'cleanup']);
    expect(harness.recorder.types.at(-1)).toBe('sessionClosed');
    expect(fateOf(summary)).toEqual({ state: 'killed-by-cleanup', cause: 'deadline-exceeded' });
  });

  test('a limit longer than one timer can hold is waited out in steps', async () => {
    const longest = 2 * MAXIMUM_TIMER_DELAY_MILLISECONDS + 5_000;
    const { harness } = limited({ wallClockMilliseconds: longest });
    // No attachment, so no liveness deadline expires first: the wall-clock limit is the only timer.
    await harness.session.start();
    harness.clock.advance(MAXIMUM_TIMER_DELAY_MILLISECONDS);
    harness.clock.advance(MAXIMUM_TIMER_DELAY_MILLISECONDS);
    harness.clock.advance(4_999);
    expect(harness.session.snapshot.closed).toBe(false);
    expect(harness.clock.pendingTimers).toBe(1);
    harness.clock.advance(1);
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('deadline-exceeded');
  });

  test('a timer that fires early re-arms for what is left, so the limit is never cut short', async () => {
    const manual = new ManualClock();
    const early: SessionClock = {
      // A timer that fires a millisecond early, as a real one can, except when that would be now.
      schedule: (callback, delay) => manual.schedule(callback, delay > 1 ? delay - 1 : delay),
      now: () => manual.now(),
    };
    const session = new Session({
      sessionId: SESSION_ID,
      profile: { profileId: 'shell' },
      dimensions: { columns: 80, rows: 24 },
      clock: early,
      sources: [],
      limits: { wallClockMilliseconds: WALL_CLOCK },
    });
    await session.start();
    manual.advance(WALL_CLOCK - 1);
    expect(session.snapshot.closed).toBe(false);
    manual.advance(1);
    const summary = await session.closed;
    expect(summary.cause).toBe('deadline-exceeded');
  });

  test('a session that never started has no deadline and used no time', async () => {
    const { harness } = limited({ wallClockMilliseconds: WALL_CLOCK });
    harness.clock.advance(5 * WALL_CLOCK);
    expect(harness.session.snapshot.closed).toBe(false);
    const summary = await harness.session.stop();
    expect(summary.cause).toBe('host-stop');
    expect(summary.usage).toEqual({ wallClockMilliseconds: 0, outputBytes: 0 });
  });
});

describe('the output-byte limit', () => {
  test('output at exactly the limit passes, and the next byte trips it', async () => {
    const { harness, subscription } = limited({ totalOutputBytes: OUTPUT_BYTES });
    const attachment = await startAndAttach(harness);
    subscription.push(bytesOf(OUTPUT_BYTES));
    await flush();
    expect(harness.session.snapshot.connection.kind).toBe('attached');
    expect(deliveredBytes(harness)).toEqual([OUTPUT_BYTES]);
    attachment.outputParsedThrough(OUTPUT_BYTES);
    subscription.push(bytesOf(1));
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('output-limit-exceeded');
    expect(summary.usage.outputBytes).toBe(OUTPUT_BYTES + 1);
    expect(deliveredBytes(harness)).toEqual([OUTPUT_BYTES]);
    expect(summary.drain).toEqual({ state: 'truncated', unavailableBytes: 1 });
    expect(harness.recorder.ofType('attachmentRevoked')).toEqual([
      { type: 'attachmentRevoked', generation: 1, cause: 'output-limit-exceeded' },
    ]);
  });

  test('the chunk that crosses the limit is delivered up to it and dropped beyond it', async () => {
    const { harness, subscription } = limited({ totalOutputBytes: OUTPUT_BYTES });
    await startAndAttach(harness);
    subscription.push(bytesOf(6));
    subscription.push(bytesOf(6));
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('output-limit-exceeded');
    expect(deliveredBytes(harness)).toEqual([6, 4]);
    expect(summary.usage.outputBytes).toBe(12);
    expect(summary.drain).toEqual({ state: 'truncated', unavailableBytes: 10 + 2 });
  });

  test('every source byte counts, the ones dropped after the revoke included', async () => {
    const { harness, subscription } = limited({ totalOutputBytes: OUTPUT_BYTES });
    const attachment = await startAndAttach(harness);
    attachment.stop();
    subscription.push(bytesOf(5));
    subscription.push(bytesOf(7));
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('attachment-stop');
    expect(summary.usage.outputBytes).toBe(12);
    expect(deliveredBytes(harness)).toEqual([]);
    expect(summary.drain.unavailableBytes).toBe(12);
  });

  test('the limit is cumulative across chunks', async () => {
    const { harness, subscription } = limited({ totalOutputBytes: OUTPUT_BYTES });
    await startAndAttach(harness);
    for (let chunk = 0; chunk < 5; chunk += 1) subscription.push(bytesOf(2));
    expect(harness.session.snapshot.connection.kind).toBe('attached');
    subscription.push(bytesOf(1));
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('output-limit-exceeded');
  });
});

describe('two causes race: the one that fired first is the one recorded', () => {
  type Trigger = 'deadline' | 'output' | 'stop' | 'detach';
  const CAUSE: Record<Trigger, CloseCause> = {
    deadline: 'deadline-exceeded',
    output: 'output-limit-exceeded',
    stop: 'attachment-stop',
    detach: 'disconnect',
  };
  const orders: readonly (readonly [Trigger, Trigger])[] = [
    ['deadline', 'output'],
    ['output', 'deadline'],
    ['deadline', 'stop'],
    ['stop', 'deadline'],
    ['deadline', 'detach'],
    ['detach', 'deadline'],
    ['output', 'stop'],
    ['stop', 'output'],
    ['output', 'detach'],
    ['detach', 'output'],
  ];

  test.each(orders)('%s, then %s', async (first, second) => {
    const { harness, subscription } = limited({
      wallClockMilliseconds: WALL_CLOCK,
      totalOutputBytes: OUTPUT_BYTES,
    });
    const attachment = await startAndAttach(harness);
    const fire = (trigger: Trigger): void => {
      if (trigger === 'deadline') harness.clock.advance(WALL_CLOCK);
      else if (trigger === 'output') subscription.push(bytesOf(OUTPUT_BYTES + 1));
      else if (trigger === 'stop') attachment.stop();
      else void attachment.detach();
    };
    fire(first);
    fire(second);
    const summary = await harness.session.closed;
    expect(summary.cause).toBe(CAUSE[first]);
    expect(harness.recorder.ofType('sessionClosed')).toHaveLength(1);
    expect(harness.backend?.calls.filter((call) => call.call === 'cleanup')).toHaveLength(1);
    expect(harness.clock.pendingTimers).toBe(0);
  });
});

describe('expiry meets the session lifecycle', () => {
  test('during startup the session closes as closed-during-startup and the late start is cleaned up', async () => {
    const start = createDeferred<void>();
    const { harness } = limited(
      { wallClockMilliseconds: WALL_CLOCK },
      { backend: { start: () => start.promise } },
    );
    await startAndAttach(harness);
    harness.clock.advance(WALL_CLOCK);
    expect(harness.session.snapshot.process).toEqual({
      kind: 'failed',
      reason: 'closed-during-startup',
    });
    start.resolve();
    const summary = await harness.session.closed;
    expect(summary).toMatchObject({
      cause: 'deadline-exceeded',
      process: { kind: 'failed', reason: 'closed-during-startup' },
    });
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['start', 'cleanup']);
    expect(fateOf(summary)).toEqual({
      state: 'failed-to-start',
      reason: 'closed-during-startup',
    });
  });

  test('the output limit during startup is not reachable: no source is read before the process runs', async () => {
    const start = createDeferred<void>();
    const { harness, subscription } = limited(
      { totalOutputBytes: OUTPUT_BYTES },
      { backend: { start: () => start.promise } },
    );
    await startAndAttach(harness);
    expect(subscription.subscribed).toBe(false);
    start.resolve();
    await flush();
    expect(subscription.subscribed).toBe(true);
    expect(harness.session.snapshot.closed).toBe(false);
  });

  test('after a natural exit the expiry has no effect: the cause, the attachment and the drain stand', async () => {
    const { harness, subscription } = limited({
      wallClockMilliseconds: WALL_CLOCK,
      totalOutputBytes: OUTPUT_BYTES,
    });
    const attachment = await startAndAttach(harness);
    subscription.push(bytesOf(5));
    harness.session.reportProcessExit(0, null);
    harness.clock.advance(WALL_CLOCK);
    subscription.push(bytesOf(OUTPUT_BYTES));
    expect(harness.session.snapshot.closed).toBe(false);
    expect(harness.session.snapshot.connection.kind).toBe('attached');
    expect(harness.recorder.ofType('attachmentRevoked')).toEqual([]);
    subscription.end();
    attachment.outputParsedThrough(5 + OUTPUT_BYTES);
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('process-exit');
    expect(summary.process).toEqual({ kind: 'exited', exitCode: 0, signal: null });
    expect(summary.drain).toEqual({ state: 'drained', unavailableBytes: 0 });
    expect(summary.usage.outputBytes).toBe(5 + OUTPUT_BYTES);
    expect(deliveredBytes(harness)).toEqual([5, OUTPUT_BYTES]);
    expect(fateOf(summary)).toEqual({ state: 'exited', exitCode: 0, signal: null });
  });

  test('after the close has finished there is nothing left to expire', async () => {
    const { harness } = limited({ wallClockMilliseconds: WALL_CLOCK });
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(harness.clock.pendingTimers).toBe(0);
    harness.clock.advance(10 * WALL_CLOCK);
    expect(await harness.session.closed).toBe(summary);
    expect(harness.recorder.ofType('sessionClosed')).toHaveLength(1);
  });
});

describe('what a session used', () => {
  test('the core always measures wall clock and output bytes, and the backend adds nothing it did not report', async () => {
    const { harness, subscription } = limited({});
    await startAndAttach(harness);
    harness.clock.advance(250);
    subscription.push(bytesOf(3));
    const summary = await harness.session.stop();
    expect(summary.usage).toEqual({ wallClockMilliseconds: 250, outputBytes: 3 });
    expect(Object.keys(summary.usage).toSorted()).toEqual(['outputBytes', 'wallClockMilliseconds']);
    expect(Object.isFrozen(summary.usage)).toBe(true);
  });

  test('a figure the backend reports is added, zero included', async () => {
    const { harness } = limited(
      {},
      { backend: { usage: () => ({ cpuMilliseconds: 0, peakMemoryBytes: 8_192 }) } },
    );
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(summary.usage).toEqual({
      wallClockMilliseconds: 0,
      outputBytes: 0,
      cpuMilliseconds: 0,
      peakMemoryBytes: 8_192,
    });
  });

  const unusable: readonly (readonly [string, () => BackendUsage | undefined])[] = [
    ['a negative figure', () => ({ cpuMilliseconds: -1, peakMemoryBytes: -5 })],
    ['a fractional figure', () => ({ cpuMilliseconds: 1.5 })],
    ['a figure that is not a number', () => ({ cpuMilliseconds: Number.NaN })],
    ['nothing', () => undefined],
    [
      'a report that throws',
      () => {
        throw new Error('the cgroup is gone');
      },
    ],
  ];

  test.each(unusable)('%s is absent, never zero', async (_name, usage) => {
    const { harness } = limited({}, { backend: { usage } });
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(summary.cause).toBe('host-stop');
    expect(Object.keys(summary.usage).toSorted()).toEqual(['outputBytes', 'wallClockMilliseconds']);
  });

  test('a session with no process still counts what its sources gave', async () => {
    const stream = createScriptedStream('stdout');
    const harness = createHarness({ backend: false, sources: [stream.source] });
    const attachment = await startAndAttach(harness);
    stream.push(bytesOf(9));
    await flush();
    attachment.outputParsedThrough(9);
    stream.end();
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('source-complete');
    expect(summary.usage.outputBytes).toBe(9);
  });
});

describe('a launch the backend cannot honor never starts it', () => {
  const mounts = [
    {
      id: 'workspace',
      source: { kind: 'directory', path: '/srv/workspace' },
      target: '/workspace',
      access: 'read-write',
      lifetime: 'session',
    },
  ] as const;

  async function refused(harness: ReturnType<typeof createHarness>) {
    expect(harness.session.unsupportedLaunch).toBe(true);
    await harness.session.start();
    const summary = await harness.session.closed;
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['cleanup']);
    expect(harness.session.startFailureCode).toBe('unsupported-runtime');
    expect(summary).toMatchObject({
      cause: 'start-failed',
      process: { kind: 'failed', reason: 'start-rejected' },
      cleanup: 'complete',
    });
    return summary;
  }

  test('mounts on a backend that does not state supportsMounts', async () => {
    const harness = createHarness({ declared: { mounts } });
    expect(fateOf(await refused(harness))).toEqual({
      state: 'failed-to-start',
      reason: 'start-rejected',
    });
  });

  test('mounts on a backend that states supportsMounts: false', async () => {
    await refused(createHarness({ declared: { mounts }, backend: { supportsMounts: false } }));
  });

  test('mounts on a session with no backend at all', async () => {
    const harness = createHarness({ declared: { mounts }, backend: false });
    expect(harness.session.unsupportedLaunch).toBe(true);
    await harness.session.start();
    expect(await harness.session.closed).toMatchObject({ cause: 'start-failed' });
    expect(harness.session.startFailureCode).toBe('unsupported-runtime');
  });

  test.each([
    ['cpuMilliseconds', { cpuMilliseconds: 1_000 }],
    ['memoryBytes', { memoryBytes: 1_024 }],
    ['processCount', { processCount: 8 }],
  ] as const)('%s when the backend does not list it', async (_name, limits) => {
    await refused(createHarness({ declared: { limits } }));
  });

  test('one unlisted limit among listed and core ones is enough', async () => {
    await refused(
      createHarness({
        declared: {
          limits: { wallClockMilliseconds: 1_000, cpuMilliseconds: 1, memoryBytes: 1 },
        },
        backend: { enforcedLimits: ['cpuMilliseconds'] },
      }),
    );
  });

  test('a backend that supports mounts and lists its limits starts', async () => {
    const harness = createHarness({
      declared: { mounts, limits: { cpuMilliseconds: 1_000, wallClockMilliseconds: 5_000 } },
      backend: { supportsMounts: true, enforcedLimits: ['cpuMilliseconds'] },
    });
    expect(harness.session.unsupportedLaunch).toBe(false);
    await startAndAttach(harness);
    expect(harness.backend?.calls.map((call) => call.call)).toEqual(['start']);
    expect(harness.session.snapshot.process).toEqual({ kind: 'running' });
    await harness.session.stop();
  });

  test('the core limits need no listing, and no declaration needs none', async () => {
    const harness = createHarness({
      declared: { limits: { wallClockMilliseconds: 5_000, totalOutputBytes: 100 } },
    });
    expect(harness.session.unsupportedLaunch).toBe(false);
    expect(createHarness().session.unsupportedLaunch).toBe(false);
    await harness.session.stop();
  });
});

describe('a malformed declaration builds no session', () => {
  test('limits are validated before any source is opened', () => {
    const stream = createScriptedStream('pty');
    expect(
      () =>
        new Session({
          sessionId: SESSION_ID,
          profile: { profileId: 'shell' },
          dimensions: { columns: 80, rows: 24 },
          clock: new ManualClock(),
          sources: [stream.source],
          backend: createScriptedBackend(),
          limits: { wallClockMilliseconds: 0 },
        }),
    ).toThrow(ResourceDeclarationError);
    expect(stream.readCount).toBe(0);
  });

  test('mounts are validated before any source is opened', () => {
    expect(
      () =>
        new Session({
          sessionId: SESSION_ID,
          profile: { profileId: 'shell' },
          dimensions: { columns: 80, rows: 24 },
          clock: new ManualClock(),
          sources: [],
          mounts: [{ id: 'X' }] as never,
        }),
    ).toThrow(ResourceDeclarationError);
  });
});

describe('the launch is dropped with the session', () => {
  test('the declarations are held while the session lives and read undefined once it has closed', async () => {
    const { harness } = limited({ wallClockMilliseconds: WALL_CLOCK });
    await startAndAttach(harness);
    expect(harness.session.launch?.limits).toEqual({ wallClockMilliseconds: WALL_CLOCK });
    await harness.session.stop();
    expect(harness.session.launch).toBeUndefined();
  });

  test('the session releases its backend once it has closed, and says what it owned', async () => {
    const { harness } = limited({ wallClockMilliseconds: WALL_CLOCK });
    await startAndAttach(harness);
    expect(harness.session.holdsBackend).toBe(true);
    await harness.session.stop();
    expect(harness.session.holdsBackend).toBe(false);
    expect(harness.session.snapshot.ownership.process).toBe('owned');
    // A second stop, after the release, has nothing left to reach and changes nothing.
    await harness.session.stop();
    expect(harness.session.holdsBackend).toBe(false);
  });

  test('the session holds a copy: changing the caller limits afterwards changes nothing', async () => {
    const limits = { wallClockMilliseconds: WALL_CLOCK };
    const { harness } = limited(limits);
    await startAndAttach(harness);
    limits.wallClockMilliseconds = 1;
    harness.clock.advance(WALL_CLOCK - 1);
    expect(harness.session.snapshot.closed).toBe(false);
    harness.clock.advance(1);
    const summary = await harness.session.closed;
    expect(summary.cause).toBe('deadline-exceeded');
  });
});
