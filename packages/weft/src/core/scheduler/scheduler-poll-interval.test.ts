import { describe, expect, it, jest, spyOn } from 'bun:test';

import { MemoryStorage, type ScanOptions } from '@lostgradient/storage';
import {
  advanceTimersByTime,
  useFakeTimers,
  waitForCondition,
  yieldToEventLoop,
} from '@lostgradient/testing/fake-timers';
import { Engine } from '../engine.ts';
import type { CleanupWarningEvent } from '../events.ts';
import { Scheduler } from './scheduler-class.ts';

function createScheduler(pollIntervalMs: number): Scheduler {
  useFakeTimers(Date.UTC(2026, 0, 1));
  return new Scheduler({ storage: new MemoryStorage(), onTimerFired: () => {}, pollIntervalMs });
}

/** A storage whose scans fail while it is away. */
class LeavingStorage extends MemoryStorage {
  away = false;
  refused = 0;
  /** Waited for by a scan before it looks whether the storage is away. */
  held: { readonly reached: () => void; readonly released: Promise<void> } | undefined;

  override async *scan(prefix: string, options?: ScanOptions): AsyncIterable<[string, Uint8Array]> {
    const held = this.held;
    held?.reached();
    await held?.released;
    if (this.away) {
      this.refused += 1;
      throw new Error('The store could not be reached');
    }
    yield* super.scan(prefix, options);
  }
}

describe('a poll that cannot read its storage', () => {
  // An unhandled rejection ends the process, and with it everything that waits for the storage.
  it('is told of once when the storage goes and once when it is back, and the timer fires then', async () => {
    const storage = new LeavingStorage();
    const fired: string[] = [];
    const warnings: Error[] = [];
    const scheduler = new Scheduler({
      storage,
      onTimerFired: (entry) => {
        fired.push(entry.id);
      },
      onWarning: (warning) => warnings.push(warning),
      pollIntervalMs: 5,
    });
    const polls = async (times: number) => {
      const before = storage.refused;
      await waitForCondition(() => storage.refused >= before + times, { label: 'the polls' });
    };
    await scheduler.schedule({ id: 'due', workflowId: 'one', fireAt: Date.now(), kind: 'sleep' });
    storage.away = true;
    scheduler.start();
    await polls(4);
    const gone = new Error('The store could not be reached');
    expect(warnings).toEqual([gone]);
    expect(fired).toEqual([]);

    storage.away = false;
    await waitForCondition(() => warnings.length > 1, { label: 'the storage to be back' });
    expect(fired).toEqual(['due']);
    const back = new Error('The timer poll can read its storage again.');
    expect(warnings).toEqual([gone, back]);

    storage.away = true;
    await polls(4);
    expect(warnings).toEqual([gone, back, gone]);
    await scheduler.stop();
  });

  it.each(['fails', 'succeeds'] as const)(
    'says nothing when it %s after the scheduler stopped',
    async (ends) => {
      const storage = new LeavingStorage();
      const warnings: string[] = [];
      const scheduler = new Scheduler({
        storage,
        onTimerFired: () => undefined,
        onWarning: ({ message }) => warnings.push(message),
        pollIntervalMs: 5,
      });
      const told = ends === 'fails' ? [] : ['The store could not be reached'];
      storage.away = ends === 'succeeds';
      scheduler.start();
      await waitForCondition(() => warnings.length === told.length, { label: 'the first polls' });
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      storage.held = { reached: reached.resolve, released: released.promise };
      await reached.promise;
      const stopped = scheduler.stop();
      storage.away = ends === 'fails';
      released.resolve();
      await stopped;
      // load-proof: the poll has settled, so only the microtask that would tell of it is pending.
      await yieldToEventLoop();
      expect(warnings).toEqual(told);
    },
  );

  it('is told of by an engine as a cleanup warning', async () => {
    const storage = new LeavingStorage();
    await using engine = await Engine.create({ storage, schedulerPollIntervalMs: 5 });
    const warned = Promise.withResolvers<CleanupWarningEvent>();
    engine.addEventListener('cleanup:warning', (event) => {
      storage.away = false;
      warned.resolve(event);
    });
    storage.away = true;
    const warning = await warned.promise;
    expect(warning.source).toBe('timerPoll');
    expect(warning.error.message).toBe('The store could not be reached');
  });
});

describe('a stored timer that cannot be decoded', () => {
  it.each(['wf-deadline:', 'wf-delayed:', 'schedule-due:', 'wf-cleanup:', 'wf-teardown:'])(
    'is left under %s and told of once, and the other timers fire',
    async (prefix) => {
      const storage = new MemoryStorage();
      const key = `${prefix}0000000000000001:bad`;
      const garbage = new TextEncoder().encode('garbage');
      await storage.put(key, garbage);
      const fired: string[] = [];
      const warnings: Error[] = [];
      const scheduler = new Scheduler({
        storage,
        onTimerFired: (entry) => {
          fired.push(entry.id);
        },
        onWarning: (warning) => warnings.push(warning),
      });
      const fireAt = Date.now();
      await scheduler.schedule({ id: 'due', workflowId: 'one', fireAt, kind: 'sleep' });
      // A host that asks when to come back is not told to come at once for a timer never delivered.
      expect(await scheduler.nextDueAt()).toBe(fireAt);
      await scheduler.tick();
      // A second poll reads the entry again, and says nothing new of it.
      await scheduler.tick();
      expect(fired).toEqual(['due']);
      expect(warnings.map(({ message }) => message)).toEqual([
        `The timer entry at "${key}" cannot be decoded, and is skipped.`,
      ]);
      expect(warnings[0]!.cause).toBeInstanceOf(Error);
      expect(await storage.get(key)).toEqual(garbage);
    },
  );
});

describe('the next timer that is due', () => {
  // A host without a poll of its own sleeps until the time this names, or for good without one.
  it.each([8, 9, 1_000, 9_999])(
    'is found and fires behind %i entries that cannot be decoded',
    async (count) => {
      const storage = new MemoryStorage();
      const garbage = new TextEncoder().encode('garbage');
      for (let index = 0; index < count; index += 1) {
        await storage.put(`wf-deadline:${String(index).padStart(16, '0')}:bad`, garbage);
      }
      const fired: string[] = [];
      const scheduler = new Scheduler({
        storage,
        onTimerFired: ({ id }) => void fired.push(id),
        onWarning: () => undefined,
      });
      await scheduler.schedule({ id: 'due', workflowId: 'one', fireAt: 5_000, kind: 'sleep' });
      await scheduler.schedule({ id: 'later', workflowId: 'two', fireAt: 5_001, kind: 'sleep' });
      expect(await scheduler.nextDueAt()).toBe(5_000);
      await scheduler.tick(5_000);
      expect(fired).toEqual(['due']);
    },
  );

  it('is one of at most 1,000 that one poll fires', async () => {
    const storage = new MemoryStorage();
    await storage.put('wf-deadline:0000000000000001:bad', new TextEncoder().encode('garbage'));
    let fired = 0;
    const scheduler = new Scheduler({
      storage,
      onTimerFired: () => void (fired += 1),
      onWarning: () => undefined,
    });
    for (let index = 0; index < 1_001; index += 1) {
      await scheduler.schedule({
        id: `t${index}`,
        workflowId: 'one',
        fireAt: 5_000,
        kind: 'sleep',
      });
    }
    await scheduler.tick(5_000);
    expect(fired).toBe(1_000);
    await scheduler.tick(5_000);
    expect(fired).toBe(1_001);
  });
});

describe('Scheduler.setPollInterval', () => {
  it.each([[0], [-5], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    'rejects an interval that is not a positive safe integer (%p)',
    (interval) => {
      const scheduler = createScheduler(1_000);
      expect(() => scheduler.setPollInterval(interval)).toThrow(RangeError);
    },
  );

  it('leaves a stopped scheduler unarmed and starts it at the new interval', async () => {
    const scheduler = createScheduler(1_000);
    const tick = spyOn(scheduler, 'tick').mockResolvedValue(undefined);
    scheduler.start();
    await scheduler.stop();
    const timersBefore = jest.getTimerCount();

    scheduler.setPollInterval(100);
    expect(jest.getTimerCount()).toBe(timersBefore);

    scheduler.start();
    await advanceTimersByTime(300);
    expect(tick).toHaveBeenCalledTimes(3);
    await scheduler.stop();
  });

  it('re-arms a running scheduler once, at the new interval', async () => {
    const scheduler = createScheduler(1_000);
    const tick = spyOn(scheduler, 'tick').mockResolvedValue(undefined);
    scheduler.start();
    const timersBefore = jest.getTimerCount();

    scheduler.setPollInterval(250);

    expect(jest.getTimerCount()).toBe(timersBefore);
    await advanceTimersByTime(1_000);
    expect(tick).toHaveBeenCalledTimes(4);
    await scheduler.stop();
  });
});
