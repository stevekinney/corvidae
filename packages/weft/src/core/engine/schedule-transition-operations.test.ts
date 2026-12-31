/**
 * COR-67: `pauseSchedule`/`resumeSchedule`/`cancelSchedule` accept an optional
 * `ScheduleTransitionOptions` so a consumer keeping its own durable
 * projection in step with the engine's schedule state can fold its own
 * put operations — guarded by expected-value conditions on its own keys —
 * into the SAME storage commit that persists the schedule's status
 * transition.
 *
 * This suite proves the point of the feature: atomicity. A successful call
 * commits both sides together. A call whose own guard has gone stale
 * (simulating a concurrent write to the caller's key between the caller's
 * read and this call — the "injected failure between them") commits NEITHER
 * side: the schedule keeps its prior status and the caller's key keeps
 * whatever the concurrent writer left there.
 */
import { describe, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { KEYS } from '../../storage/keys.ts';
import { Engine } from '../engine.ts';
import { workflow as defineWorkflow } from '../types.ts';
import { ScheduleReservedKeyError } from './schedule-reserved-key-error.ts';
import { ScheduleStaleRevisionError } from './schedule-stale-revision-error.ts';

const START = Date.UTC(2026, 0, 1, 0, 0, 0);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeText(value: string): Uint8Array {
  return encoder.encode(value);
}

function decodeText(bytes: Uint8Array | null): string | null {
  return bytes === null ? null : decoder.decode(bytes);
}

function newEngine(storage: MemoryStorage): Engine {
  const engine = new Engine({ storage, getNow: () => START, backgroundTasks: 'manual' });
  engine.register(
    defineWorkflow({ name: 'cor-67-noop' }).execute(async function* () {
      return 'done';
    }),
  );
  return engine;
}

describe('COR-67: schedule transition atomicity', () => {
  it('commits a caller-supplied operation together with the schedule state transition', async () => {
    const storage = new MemoryStorage();
    const engine = newEngine(storage);
    try {
      const projectionKey = 'app:cor-67-test:projection:atomic-success';
      await storage.batch([{ type: 'put', key: projectionKey, value: encodeText('v1') }]);

      const handle = await engine.schedule('cor-67-noop', null, '0 9 * * *', {
        id: 'atomic-success',
      });

      await engine.pauseSchedule('atomic-success', {
        additionalOperations: [{ type: 'put', key: projectionKey, value: encodeText('paused') }],
        extraConditions: [{ key: projectionKey, expectedValue: encodeText('v1') }],
      });

      const summary = await handle.describe();
      expect(summary.status).toBe('paused');
      expect(decodeText(await storage.get(projectionKey))).toBe('paused');
    } finally {
      engine[Symbol.dispose]();
    }
  });

  it('commits NEITHER side when the caller-supplied condition loses the compare-and-swap', async () => {
    const storage = new MemoryStorage();
    const engine = newEngine(storage);
    try {
      const projectionKey = 'app:cor-67-test:projection:atomic-failure';
      // The caller reads its own key here, planning to guard this call on 'v1'.
      await storage.batch([{ type: 'put', key: projectionKey, value: encodeText('v1') }]);

      const handle = await engine.schedule('cor-67-noop', null, '0 9 * * *', {
        id: 'atomic-failure',
      });

      // Injected failure: a concurrent writer changes the caller's own key
      // between that read and the guarded call below.
      await storage.batch([
        { type: 'put', key: projectionKey, value: encodeText('concurrent-write') },
      ]);

      class ProjectionConflictError extends Error {}

      expect(
        await throwingRejectionOf(
          engine.pauseSchedule('atomic-failure', {
            additionalOperations: [
              { type: 'put', key: projectionKey, value: encodeText('paused') },
            ],
            extraConditions: [{ key: projectionKey, expectedValue: encodeText('v1') }],
            onExtraConditionsLost: () => new ProjectionConflictError('stale projection guard'),
          }),
        ),
      ).toThrow(ProjectionConflictError);

      // Neither side landed: the schedule is still active...
      const summary = await handle.describe();
      expect(summary.status).toBe('active');
      // ...and the projection key still holds the concurrent writer's value,
      // not the caller's rejected 'paused' write.
      expect(decodeText(await storage.get(projectionKey))).toBe('concurrent-write');
    } finally {
      engine[Symbol.dispose]();
    }
  });

  it('falls back to a generic lost-precondition error when extraConditions loses the CAS and no onExtraConditionsLost is supplied', async () => {
    const storage = new MemoryStorage();
    const engine = newEngine(storage);
    try {
      const projectionKey = 'app:cor-67-test:projection:atomic-default-error';
      await storage.batch([{ type: 'put', key: projectionKey, value: encodeText('v1') }]);
      await engine.schedule('cor-67-noop', null, '0 9 * * *', { id: 'atomic-default-error' });
      await storage.batch([{ type: 'put', key: projectionKey, value: encodeText('changed') }]);

      expect(
        await throwingRejectionOf(
          engine.pauseSchedule('atomic-default-error', {
            extraConditions: [{ key: projectionKey, expectedValue: encodeText('v1') }],
          }),
        ),
      ).toThrow(/lost its precondition/);
    } finally {
      engine[Symbol.dispose]();
    }
  });

  it('resumeSchedule and cancelSchedule accept the same options and commit atomically', async () => {
    const storage = new MemoryStorage();
    const engine = newEngine(storage);
    try {
      const resumeKey = 'app:cor-67-test:projection:resume';
      const cancelKey = 'app:cor-67-test:projection:cancel';

      const resumeHandle = await engine.schedule('cor-67-noop', null, '0 9 * * *', {
        id: 'resume-target',
      });
      await resumeHandle.pause();
      await engine.resumeSchedule('resume-target', {
        additionalOperations: [{ type: 'put', key: resumeKey, value: encodeText('resumed') }],
      });
      const resumedSummary = await resumeHandle.describe();
      expect(resumedSummary.status).toBe('active');
      expect(decodeText(await storage.get(resumeKey))).toBe('resumed');

      const cancelHandle = await engine.schedule('cor-67-noop', null, '0 9 * * *', {
        id: 'cancel-target',
      });
      await engine.cancelSchedule('cancel-target', {
        additionalOperations: [{ type: 'put', key: cancelKey, value: encodeText('cancelled') }],
      });
      const cancelledSummary = await cancelHandle.describe();
      expect(cancelledSummary.status).toBe('cancelled');
      expect(decodeText(await storage.get(cancelKey))).toBe('cancelled');
    } finally {
      engine[Symbol.dispose]();
    }
  });

  it.each(['active-at-fire', 'pinned'] as const)(
    'updateSchedule commits the caller’s operations with the update, or neither, when %s',
    async (revisionPolicy) => {
      const storage = new MemoryStorage();
      const engine = newEngine(storage);
      try {
        const key = 'app:cor-3729-test:projection:update';
        const handle = await engine.schedule('cor-67-noop', null, '0 9 * * *', { id: 'updated' });
        const update = (value: string) =>
          engine.updateSchedule('updated', '0 10 * * *', {
            revisionPolicy,
            expectedRevision: 1,
            additionalOperations: [{ type: 'put', key, value: encodeText(value) }],
          });

        await update('v1');
        expect(await handle.describe()).toMatchObject({ revision: 2, revisionPolicy });
        expect(decodeText(await storage.get(key))).toBe('v1');

        expect(await throwingRejectionOf(update('v2'))).toThrow(ScheduleStaleRevisionError);
        expect(decodeText(await storage.get(key))).toBe('v1');
      } finally {
        engine[Symbol.dispose]();
      }
    },
  );

  it('pauseSchedule commits the caller’s operations on a paused schedule too', async () => {
    const storage = new MemoryStorage();
    const engine = newEngine(storage);
    try {
      const key = 'app:cor-3729-test:projection:pause';
      const handle = await engine.schedule('cor-67-noop', null, '0 9 * * *', { id: 'twice' });
      await engine.pauseSchedule('twice');

      await engine.pauseSchedule('twice', {
        additionalOperations: [{ type: 'put', key, value: encodeText('paused') }],
      });

      expect(await handle.describe()).toMatchObject({ status: 'paused', revision: 3 });
      expect(decodeText(await storage.get(key))).toBe('paused');
    } finally {
      engine[Symbol.dispose]();
    }
  });

  it('updateSchedule refuses an operation on a key of Weft’s own', async () => {
    const engine = newEngine(new MemoryStorage());
    try {
      await engine.schedule('cor-67-noop', null, '0 9 * * *', { id: 'guarded' });
      const refused = await throwingRejectionOf(
        engine.updateSchedule('guarded', '0 10 * * *', {
          additionalOperations: [{ type: 'delete', key: KEYS.schedule('guarded') }],
        }),
      );
      expect(refused).toThrow(ScheduleReservedKeyError);
    } finally {
      engine[Symbol.dispose]();
    }
  });
});
