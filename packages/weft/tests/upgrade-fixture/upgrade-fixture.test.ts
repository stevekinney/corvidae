/**
 * An upgrade within one schema version keeps the runs a store holds.
 *
 * `weft-store.sqlite` was written by a published Weft release (`provenance.json`; rebuild it with
 * `generate.ts`). Each test reopens a copy of it with the code under test and checks what an
 * operator who upgraded would need: retained runs read back as the old release recorded them,
 * parked runs recover and finish, and maintenance purges only what retention expired.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { Engine } from '../../src/core/engine.ts';
import { verifyEventLog } from '../../src/core/event-log-verify.ts';
import {
  CURRENT_PERSISTED_DATA_SCHEMA_VERSION,
  PERSISTED_DATA_SCHEMA_VERSION_KEY,
} from '../../src/core/persisted-data-incompatible-error.ts';
import {
  CURRENT_CHECKPOINT_SCHEMA_VERSION,
  activity,
  workflow,
  type RetentionPolicy,
} from '../../src/core/types.ts';
import { KEYS } from '../../src/storage/keys.ts';
import provenance from './provenance.json';
import recorded from './recorded.json';
import story from './story.json';

const fixtureDirectory = import.meta.dir;
const { runs } = story;
const HOUR = 3_600_000;

// These definitions mirror `write-store.mjs`. The names, versions and bodies must match what the
// published release ran, because a recovered run replays through them.
const reserveStock = activity({ name: 'reserve-stock', execute: async () => 'reserved' });
const definitions = {
  order: workflow({ name: 'order', version: '1' })
    .activities({ 'reserve-stock': reserveStock })
    .execute(async function* (ctx, input: unknown) {
      const reservation = yield* ctx.run(reserveStock);
      return { input, reservation };
    }),
  'failing-order': workflow({ name: 'failing-order', version: '1' })
    .activities({ 'reserve-stock': reserveStock })
    .execute(async function* (ctx) {
      yield* ctx.run(reserveStock);
      const failure = new Error('payment-declined');
      failure.stack = `${failure.name}: ${failure.message}`;
      throw failure;
    }),
  'timed-order': workflow({ name: 'timed-order', version: '1' }).execute(async function* (ctx) {
    yield* ctx.sleep(runs.parkedOnTimer.sleepMilliseconds);
    return 'timer-fired';
  }),
  'signalled-order': workflow({ name: 'signalled-order', version: '1' }).execute(
    async function* (ctx) {
      const payload = yield* ctx.waitForSignal('approve');
      return { approved: payload };
    },
  ),
};

function createEngine(
  storage: BunSQLiteStorage,
  clock: { now: number },
  retention: RetentionPolicy | undefined,
) {
  return Engine.create({
    storage,
    getNow: () => clock.now,
    backgroundTasks: 'manual',
    recover: false,
    startScheduler: false,
    activities: { 'reserve-stock': reserveStock },
    workflows: definitions,
    ...(retention === undefined ? {} : { retention }),
  });
}

type Opened = {
  engine: Awaited<ReturnType<typeof createEngine>>;
  storage: BunSQLiteStorage;
  clock: { now: number };
};

describe('a store written by the previous published release', () => {
  let directory: string;
  let opened: Opened | undefined;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'weft-upgrade-'));
  });

  afterEach(() => {
    opened?.engine[Symbol.dispose]();
    opened?.storage[Symbol.dispose]();
    opened = undefined;
    rmSync(directory, { recursive: true, force: true });
  });

  /** Opens a copy of the fixture, so no test writes to the committed file. */
  async function open(
    nowOffsetMilliseconds: number,
    options: { retention?: RetentionPolicy } = {},
  ): Promise<Opened> {
    const databasePath = join(directory, 'weft.sqlite');
    copyFileSync(join(fixtureDirectory, 'weft-store.sqlite'), databasePath);
    const storage = new BunSQLiteStorage(databasePath);
    const clock = { now: story.startedAt + nowOffsetMilliseconds };
    const engine = await createEngine(storage, clock, options.retention);
    opened = { engine, storage, clock };
    return opened;
  }

  it('was written by a release that stamps the schema version this code requires', () => {
    expect(provenance.weftVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(provenance.persistedDataSchemaVersion).toBe(CURRENT_PERSISTED_DATA_SCHEMA_VERSION);
    expect(provenance.checkpointSchemaVersion).toBe(CURRENT_CHECKPOINT_SCHEMA_VERSION);
  });

  it('reads every run back as the previous release recorded it', async () => {
    const { engine } = await open(2 * HOUR);

    for (const [id, expected] of Object.entries(recorded)) {
      const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
      expect(roundTrip(await engine.get(id))).toEqual(expected.state);
      expect(roundTrip(await engine.getTimeline(id))).toEqual(expected.timeline);
      expect(roundTrip(await engine.getEvents(id))).toEqual(expected.events);
    }
  });

  it('verifies the event log of every run', async () => {
    const { storage } = await open(2 * HOUR);

    for (const { id } of Object.values(runs)) {
      expect(await verifyEventLog(storage, id)).toEqual({ valid: true });
    }
  });

  it('keeps the schema stamp it was opened with', async () => {
    const { storage } = await open(2 * HOUR);

    const stamp = await storage.get(PERSISTED_DATA_SCHEMA_VERSION_KEY);
    expect(new TextDecoder().decode(stamp ?? new Uint8Array())).toBe(
      String(CURRENT_PERSISTED_DATA_SCHEMA_VERSION),
    );
  });

  it('recovers the parked runs and finishes them once the timer is due and the signal arrives', async () => {
    const { engine, clock } = await open(2 * HOUR);

    const handles = await engine.recoverAll();
    expect(handles.map((handle) => handle.id).toSorted()).toEqual(
      [runs.parkedOnSignal.id, runs.parkedOnTimer.id].toSorted(),
    );

    await engine.signal(runs.parkedOnSignal.id, 'approve', 'yes');
    expect(await engine.getHandle(runs.parkedOnSignal.id).result()).toEqual({ approved: 'yes' });

    // Before the timer is due, maintenance leaves the timer run parked.
    await engine.runMaintenance();
    const parked = await engine.get(runs.parkedOnTimer.id);
    expect(parked?.status).toBe('running');

    clock.now = story.startedAt + runs.parkedOnTimer.offsetMilliseconds + HOUR + 1;
    await engine.runMaintenance();
    expect(await engine.getHandle(runs.parkedOnTimer.id).result()).toBe('timer-fired');
  });

  it('purges the expired run, and only it, when maintenance runs', async () => {
    const { engine, storage } = await open(2 * HOUR, {
      retention: { completed: '1h', failed: '1d' },
    });

    await engine.runMaintenance();

    expect(await engine.get(runs.expiredCompleted.id)).toBeNull();
    expect(await storage.get(KEYS.workflow(runs.expiredCompleted.id))).toBeNull();
    for (const { id } of [
      runs.retainedCompleted,
      runs.failed,
      runs.parkedOnTimer,
      runs.parkedOnSignal,
    ]) {
      expect(await engine.get(id)).not.toBeNull();
    }
    const retained = await engine.get(runs.retainedCompleted.id);
    const failed = await engine.get(runs.failed.id);
    expect(retained?.status).toBe('completed');
    expect(failed?.status).toBe('failed');
  });
});
