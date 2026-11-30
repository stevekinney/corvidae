/**
 * COR-2009 — the offset clock, and a host run on it through `HostOptions.runtime`: the host's own
 * records, its Bureau's and its engine's are written at the clock's time.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost, type Host } from './host.ts';
import { createOffsetRuntime } from './offset-runtime.ts';
import { showcaseBuiltInAgents } from './showcase-agents.ts';

/** 9:00 AM CST on Monday, Nov 2, 2026: the instant the showcase host boots at. */
const NINE_AM = Date.parse('2026-11-02T09:00:00-06:00');
/** Long enough for a host to start on a slow machine, short against a day. */
const ONE_HOUR = 3_600_000;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

describe('createOffsetRuntime', () => {
  test('reads the instant it was set to, then runs on in real time', () => {
    const runtime = createOffsetRuntime(NINE_AM);
    const first = runtime.clock.now();
    expect(first).toBeGreaterThanOrEqual(NINE_AM);
    expect(first - NINE_AM).toBeLessThan(ONE_HOUR);
    expect(Date.parse(runtime.clock.nowISO())).toBeGreaterThanOrEqual(first);

    runtime.advance(46 * 60_000);
    expect(runtime.clock.now() - NINE_AM).toBeGreaterThanOrEqual(46 * 60_000);

    const october = Date.parse('2026-10-23T08:00:00-05:00');
    runtime.setTime(october);
    expect(runtime.clock.now()).toBeGreaterThanOrEqual(october);
    expect(runtime.clock.now() - october).toBeLessThan(ONE_HOUR);
  });

  test('never moves backwards by advancing', () => {
    const runtime = createOffsetRuntime(NINE_AM);
    expect(() => runtime.advance(-1)).toThrow(RangeError);
    expect(() => runtime.advance(Number.NaN)).toThrow(RangeError);
  });

  test('held, reads its instant however much real time passes, and runs on from it once resumed (COR-2632)', () => {
    let real = Date.parse('2026-11-22T12:00:00Z');
    const runtime = createOffsetRuntime(NINE_AM, { realNow: () => real });
    real += 5_000;
    expect(runtime.clock.now()).toBe(NINE_AM + 5_000);

    const fire = Date.parse('2026-10-23T08:00:00-05:00');
    runtime.hold(fire);
    real += 60_000;
    expect(runtime.clock.now()).toBe(fire);
    // Held, it is still moved by the story: a paced step, and a jump to another moment.
    runtime.advance(12_000);
    expect(runtime.clock.now()).toBe(fire + 12_000);
    runtime.setTime(fire + 20_000);
    real += 60_000;
    expect(runtime.clock.now()).toBe(fire + 20_000);

    runtime.resume();
    expect(runtime.clock.now()).toBe(fire + 20_000);
    real += 1_000;
    expect(runtime.clock.now()).toBe(fire + 21_000);
    // A running clock is left as it is.
    runtime.resume();
    expect(runtime.clock.now()).toBe(fire + 21_000);
  });
});

describe('a host on an offset clock', () => {
  test('stamps `host.started` when the start began, before anything the start itself notices (COR-2920)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'interborough-offset-'));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    // A real clock that moves 1 ms on every read, so each read is a distinct, ordered instant.
    let reads = 0;
    const runtime = createOffsetRuntime(NINE_AM, { realNow: () => 1_000_000 + reads++ });
    const host: Host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      runtime,
      extraAgents: showcaseBuiltInAgents(),
    });
    cleanups.push(() => host.close());

    const page = await host.bureau.audit.query({ limit: 100 });
    const started = page.records.find((record) => record.type === 'host.started');
    // The first read after the offset was taken is the start's own; the Bureau, the listener and
    // every later read are newer. Before COR-2920 the record carried the time the listener was up.
    expect(Date.parse(started?.timestamp ?? '')).toBe(NINE_AM + 1);
  });

  test('records its start, and its engine schedules, at the clock’s time', async () => {
    const home = await mkdtemp(join(tmpdir(), 'interborough-offset-'));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const host: Host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      runtime: createOffsetRuntime(NINE_AM),
      extraAgents: showcaseBuiltInAgents(),
    });
    cleanups.push(() => host.close());

    const page = await host.bureau.audit.query({ limit: 100 });
    const started = page.records.find((record) => record.type === 'host.started');
    const startedAt = Date.parse(started?.timestamp ?? '');
    expect(startedAt).toBeGreaterThanOrEqual(NINE_AM);
    expect(startedAt - NINE_AM).toBeLessThan(ONE_HOUR);

    // An agent schedule's next fire is reckoned on the engine's clock: 3:00 AM tomorrow, Nov 3.
    const schedule = await host.bureau.schedules.create({
      agentName: 'assistant',
      input: 'Summarize yesterday.',
      spec: '0 3 * * *',
      timeZone: 'America/Chicago',
    });
    expect(schedule?.nextFireAt).toBe(Date.parse('2026-11-03T03:00:00-06:00'));
  });
});
