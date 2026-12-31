import { describe, expect, it, jest, spyOn } from 'bun:test';

import { MemoryStorage, type ScanOptions } from '@lostgradient/storage';
import { advanceTimersByTime, useFakeTimers } from '@lostgradient/testing/fake-timers';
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

  override async *scan(prefix: string, options?: ScanOptions): AsyncIterable<[string, Uint8Array]> {
    if (this.away) throw new Error('The store could not be reached');
    yield* super.scan(prefix, options);
  }
}

describe('a poll that cannot read its storage', () => {
  // An unhandled rejection ends the process, and with it everything that waits for the storage.
  it('hands its failure on, and a later poll delivers the timer', async () => {
    useFakeTimers(Date.UTC(2026, 0, 1));
    const storage = new LeavingStorage();
    const fired: string[] = [];
    const failures: unknown[] = [];
    const scheduler = new Scheduler({
      storage,
      onTimerFired: (entry) => {
        fired.push(entry.id);
      },
      onPollFailed: (error) => failures.push(error),
      pollIntervalMs: 1_000,
    });
    await scheduler.schedule({ id: 'due', workflowId: 'one', fireAt: Date.now(), kind: 'sleep' });
    scheduler.start();

    storage.away = true;
    await advanceTimersByTime(2_000);
    expect(failures).toEqual([
      new Error('The store could not be reached'),
      new Error('The store could not be reached'),
    ]);
    expect(fired).toEqual([]);

    storage.away = false;
    await advanceTimersByTime(1_000);
    expect(fired).toEqual(['due']);
    expect(failures).toHaveLength(2);
    await scheduler.stop();
  });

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
