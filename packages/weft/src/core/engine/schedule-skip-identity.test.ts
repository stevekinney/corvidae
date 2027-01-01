/**
 * COR-3748 — each skip of a schedule's run has an identity of its own, which taking it back can
 * name. A skip stored without one, before skips had them or by an engine that doesn't write them, is
 * taken back by its occurrence alone. Every test drives the engine's injected clock.
 */
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { KEYS } from '../../storage/keys.ts';
import { decode, encode } from '../codec.ts';
import { Engine } from '../engine.ts';
import type { ScheduleState } from '../types.ts';
import { ScheduleSkipChangedError } from './schedule-skip-changed-error.ts';
import { carryConcurrentRecords } from './schedule-timer-writes.ts';
import { registerWorkflow, tickEngine, type Clock } from './schedule.test-support.ts';
import { decodeScheduleState } from './validation/schedule-decode.ts';

const DAY = 24 * 60 * 60_000;
const START = Date.parse('2026-01-01T00:00:00.000Z');
const FIRST = Date.parse('2026-01-01T09:00:00.000Z');
const SECOND = FIRST + DAY;

const engines: Engine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine[Symbol.dispose]();
});

/** An engine over `storage` with the schedule `daily`, at nine every day. */
async function open(storage: Storage = new MemoryStorage()) {
  const clock: Clock = { now: START };
  const engine = new Engine({ storage, getNow: () => clock.now });
  engines.push(engine);
  registerWorkflow(engine, 'report', async function* () {
    return 'done';
  });
  await engine.schedule('report', null, '0 9 * * *', { id: 'daily' });
  return { engine, clock, storage };
}

async function stored(storage: Storage): Promise<Record<string, unknown>> {
  const bytes = await storage.get(KEYS.schedule('daily'));
  if (bytes === null) throw new Error('expected the schedule');
  return decode(bytes) as Record<string, unknown>;
}

async function skipsOf(engine: Engine) {
  const summary = await engine.getSchedule('daily');
  return { skipped: summary?.skippedOccurrences, identities: summary?.skipIdentities };
}

/** Skips `occurrence` and answers the identity the schedule then lists for it. */
async function skip(engine: Engine, occurrence: number): Promise<string> {
  await engine.skipNextScheduleOccurrence('daily', { occurrence });
  const { identities } = await skipsOf(engine);
  const identity = identities?.find((entry) => entry.occurrence === occurrence)?.identity;
  if (identity === undefined) throw new Error('expected the skip to have an identity');
  return identity;
}

const takeBack = (engine: Engine, occurrence: number, skipIdentity?: string) =>
  engine.unskipScheduleOccurrence('daily', {
    occurrence,
    ...(skipIdentity !== undefined && { skipIdentity }),
  });

describe('the identity of a skip', () => {
  it('is its own, stays when the run is skipped again, and goes with the skip', async () => {
    const { engine } = await open();
    const first = await skip(engine, FIRST);
    const second = await skip(engine, SECOND);
    expect(second).not.toBe(first);
    expect(await skip(engine, FIRST)).toBe(first);

    await takeBack(engine, FIRST, first);
    expect(await skipsOf(engine)).toEqual({
      skipped: [SECOND],
      identities: [{ occurrence: SECOND, identity: second }],
    });
    await takeBack(engine, SECOND, second);
    expect(await skipsOf(engine)).toEqual({ skipped: undefined, identities: undefined });
  });

  it('takes back that skip only: one made since stays, and nothing is written', async () => {
    const { engine, storage } = await open();
    const earlier = await skip(engine, FIRST);
    await takeBack(engine, FIRST, earlier);
    const later = await skip(engine, FIRST);
    expect(later).not.toBe(earlier);
    const before = await stored(storage);

    const error = await rejectionOf(takeBack(engine, FIRST, earlier));
    expect(error).toBeInstanceOf(ScheduleSkipChangedError);
    expect(error).toMatchObject({ scheduleId: 'daily', occurrence: FIRST });
    expect(await stored(storage)).toEqual(before);

    await takeBack(engine, FIRST, later);
    expect(await skipsOf(engine)).toMatchObject({ skipped: undefined });
  });

  it('changes nothing for a run that is not skipped, and is not asked for', async () => {
    const { engine } = await open();
    const earlier = await skip(engine, FIRST);
    await takeBack(engine, FIRST);
    expect(await skipsOf(engine)).toMatchObject({ skipped: undefined });
    await takeBack(engine, FIRST, earlier);
    expect(String(await rejectionOf(takeBack(engine, FIRST, '')))).toContain('skipIdentity');
  });

  it('stays through an update that keeps the run, and through the runs before it', async () => {
    const { engine, clock } = await open();
    await skip(engine, FIRST);
    const identity = await skip(engine, SECOND);
    await engine.updateSchedule('daily', '0 9 * * *', { description: 'Another description' });
    await tickEngine(engine, clock, FIRST);
    expect(await skipsOf(engine)).toEqual({
      skipped: [SECOND],
      identities: [{ occurrence: SECOND, identity }],
    });
  });
});

describe('a skip stored without an identity', () => {
  it('is listed without one, taken back by its occurrence, and refused to a caller who names one', async () => {
    const { engine, storage } = await open();
    const earlier = await skip(engine, FIRST);
    // As an engine that doesn't know the field leaves the record after any write of its own.
    const { skipIdentities: _dropped, ...record } = await stored(storage);
    await storage.put(KEYS.schedule('daily'), encode(record));
    expect(await skipsOf(engine)).toEqual({ skipped: [FIRST], identities: undefined });

    expect(await rejectionOf(takeBack(engine, FIRST, earlier))).toBeInstanceOf(
      ScheduleSkipChangedError,
    );
    const later = await skip(engine, SECOND);
    expect(await skipsOf(engine)).toEqual({
      skipped: [FIRST, SECOND],
      identities: [{ occurrence: SECOND, identity: later }],
    });
    await takeBack(engine, FIRST);
    expect(await skipsOf(engine)).toMatchObject({ skipped: [SECOND] });
  });
});

describe('a stored schedule', () => {
  it('leaves out the identity of a run that is not skipped, and is invalid with a malformed one', async () => {
    const { storage } = await open();
    const record = await stored(storage);
    const identities = [
      { occurrence: SECOND, identity: 'b' },
      { occurrence: FIRST, identity: 'a' },
      { occurrence: SECOND + DAY, identity: 'c' },
    ];
    const read = (skipIdentities: unknown) =>
      decodeScheduleState(
        encode({ ...record, skippedOccurrences: [FIRST, SECOND], skipIdentities }),
      );
    expect(read(identities)?.skipIdentities).toEqual([
      { occurrence: FIRST, identity: 'a' },
      { occurrence: SECOND, identity: 'b' },
    ]);

    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const malformed of ['a', [null], [{ occurrence: FIRST }], [{ identity: 'a' }]]) {
        expect(read(malformed)).toBeNull();
      }
    } finally {
      warn.mockRestore();
    }
  });
});

describe('a tick that carries what another engine recorded', () => {
  it('keeps the identity of each skip, theirs for a run they skipped again', async () => {
    const { engine, storage } = await open();
    await skip(engine, FIRST);
    await skip(engine, SECOND);
    const state = decodeScheduleState(encode(await stored(storage))) as ScheduleState;
    const base = { ...state, skipIdentities: [{ occurrence: SECOND, identity: 'before' }] };
    const again = { ...state, skipIdentities: [{ occurrence: SECOND, identity: 'again' }] };
    const { skipIdentities: _none, ...without } = state;

    expect(carryConcurrentRecords(base, base, again).skipIdentities).toEqual(again.skipIdentities);
    expect(carryConcurrentRecords(base, base, base).skipIdentities).toEqual(base.skipIdentities);
    expect(carryConcurrentRecords(base, base, without).skipIdentities).toBeUndefined();
  });
});
