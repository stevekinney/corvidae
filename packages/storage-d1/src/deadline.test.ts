import { describe, expect, test } from 'bun:test';

import { D1Storage, type D1Database, type D1PreparedStatement } from './index.ts';

const bytes = (value: string) => new TextEncoder().encode(value);

function recordingDatabase(batches: number[]): D1Database {
  const statement: D1PreparedStatement = {
    bind: () => statement,
    first: async () => null,
    all: async () => ({ results: [] }),
  };
  return {
    prepare: () => statement,
    batch: async (statements) => {
      batches.push(statements.length);
      return [];
    },
    exec: async () => {},
  };
}

describe('D1Storage conditional batch deadline', () => {
  const conditions = [{ key: 'session', expectedValue: bytes('active') }];
  const operations = [{ type: 'put' as const, key: 'grant', value: bytes('new') }];

  test('sends the single atomic batch when it starts before the deadline', async () => {
    const batches: number[] = [];
    const storage = new D1Storage(recordingDatabase(batches), { now: () => 999 });
    expect(await storage.conditionalBatch(conditions, operations, 1_000)).toBe(true);
    // The condition guard, the operation and the deadline guard travel in one batch.
    expect(batches).toEqual([3]);
  });

  test('sends nothing when it starts at or after the deadline', async () => {
    const batches: number[] = [];
    let now = 1_000;
    const storage = new D1Storage(recordingDatabase(batches), { now: () => now });
    expect(await storage.conditionalBatch(conditions, operations, 1_000)).toBe(false);
    now = 2_000;
    expect(await storage.conditionalBatch(conditions, operations, 1_000)).toBe(false);
    expect(batches).toEqual([]);
  });

  test('reads the clock once, after the caller supplies the deadline, and ignores it without one', async () => {
    const batches: number[] = [];
    const readings: number[] = [];
    const storage = new D1Storage(recordingDatabase(batches), {
      now: () => {
        readings.push(1);
        return 0;
      },
    });
    expect(await storage.conditionalBatch(conditions, operations)).toBe(true);
    expect(readings).toHaveLength(0);
    expect(await storage.conditionalBatch(conditions, operations, 10)).toBe(true);
    expect(readings).toHaveLength(1);
  });

  test('reports the deadline capability', () => {
    expect(new D1Storage({} as D1Database).capabilities().conditionalBatchDeadline).toBe(true);
  });
});
