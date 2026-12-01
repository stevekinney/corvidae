import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import {
  evictDurableObject,
  listDurableObjectIds,
  proxyIntoDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  type DurableObjectNamespace,
  type DurableObjectState,
} from '../runtime.ts';
import { Ledger } from './durable-object-fixtures.ts';
import { RUNTIME_NO_FETCH_MESSAGE } from './runtime-messages.ts';

type Namespace = DurableObjectNamespace & {
  idFromName(name: string): { toString(): string };
  get(id: unknown): {
    fetch(input: string, init?: { headers?: Record<string, string> }): Promise<Response>;
  };
};

const namespace = (binding: string): Namespace => env[binding] as Namespace;
const stubOf = (binding: string, name: string) => {
  const bound = namespace(binding);
  return bound.get(bound.idFromName(name));
};

async function failureOf(work: () => Promise<unknown>): Promise<Error> {
  try {
    await work();
  } catch (failure) {
    return failure as Error;
  }
  throw new Error('Expected the work to reject');
}

describe('runInDurableObject', () => {
  test('resolves to the callback return value, with the live instance', async () => {
    const stub = stubOf('LEDGER', 'returned');
    const result = await runInDurableObject<Ledger, [boolean, string]>(stub, (instance, state) => [
      instance instanceof Ledger,
      state.id.toString(),
    ]);
    expect(result[0]).toBe(true);
    expect(result[1]).toBe(namespace('LEDGER').idFromName('returned').toString());
  });

  test('works for a plain class that has its own fetch', async () => {
    const stub = stubOf('COUNTER', 'plain');
    expect(await runInDurableObject(stub, () => 'ran')).toBe('ran');
    const response = await stub.fetch('https://counter.test/');
    expect(await response.text()).toBe('1');
  });

  test('rejects with the error the callback threw', async () => {
    const failure = await failureOf(() =>
      runInDurableObject(stubOf('LEDGER', 'thrown'), () => {
        throw new RangeError('thrown inside the object');
      }),
    );
    expect(failure).toBeInstanceOf(RangeError);
    expect(failure.message).toBe('thrown inside the object');
  });

  test('reads a value from state.storage.sql', async () => {
    const rows = await runInDurableObject<unknown, { n: number }[]>(
      stubOf('LEDGER', 'sql'),
      (_instance, state) => {
        const sql = state.storage.sql as {
          exec(query: string, ...values: unknown[]): { toArray(): { n: number }[] };
        };
        sql.exec('create table if not exists numbers (n integer)');
        sql.exec('insert into numbers (n) values (?)', 41);
        return sql.exec('select n + 1 as n from numbers').toArray();
      },
    );
    expect(rows).toEqual([{ n: 42 }]);
  });
});

describe('a plain request', () => {
  test('reaches a class with no fetch as the runtime answers it', async () => {
    const failure = await failureOf(() => stubOf('SILENT', 'plain').fetch('https://silent.test/'));
    expect(failure.message).toBe(RUNTIME_NO_FETCH_MESSAGE);
  });

  test('still reaches the original fetch of a class that has one', async () => {
    const stub = stubOf('COUNTER', 'original-fetch');
    const first = await stub.fetch('https://counter.test/');
    expect(await first.text()).toBe('1');
    const second = await stub.fetch('https://counter.test/');
    expect(await second.text()).toBe('2');
  });
});

describe('runDurableObjectAlarm', () => {
  test('returns false when no alarm is set', async () => {
    expect(await runDurableObjectAlarm(stubOf('LEDGER', 'no-alarm'))).toBe(false);
  });

  test('runs alarm(), clears the alarm and returns true', async () => {
    const stub = stubOf('LEDGER', 'alarm');
    await runInDurableObject<unknown, void>(stub, (_instance, state) =>
      state.storage.setAlarm(Date.now() + 3_600_000),
    );
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const after = await runInDurableObject<unknown, [number | null, unknown]>(
      stub,
      async (_instance, state) => [
        await state.storage.getAlarm(),
        await state.storage.get('alarms-run'),
      ],
    );
    expect(after).toEqual([null, 1]);
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });
});

describe('listDurableObjectIds', () => {
  test('lists the objects of one namespace in construction order', async () => {
    const roster = namespace('ROSTER');
    const expected: string[] = [];
    for (const name of ['third', 'first', 'second']) {
      expected.push(roster.idFromName(name).toString());
      await runInDurableObject(stubOf('ROSTER', name), () => undefined);
    }
    expect(listDurableObjectIds(roster)).toEqual(expected);
    // The Ledger objects built by the other cases are not in this namespace.
    expect(listDurableObjectIds(namespace('LEDGER'))).not.toContain(expected[0]);
    expect(listDurableObjectIds(namespace('LEDGER')).length).toBeGreaterThan(0);
  });
});

describe('evictDurableObject', () => {
  test('the next request builds a new instance, and ctx.storage survives', async () => {
    const stub = stubOf('LEDGER', 'evicted');
    await runInDurableObject<Ledger, void>(stub, async (instance, state) => {
      instance.scratch = 'in memory';
      await state.storage.put('kept', 'in storage');
    });
    await evictDurableObject(stub);
    // workerd breaks every stub of an aborted object, so the next request takes a new one.
    const after = await runInDurableObject<Ledger, [string | undefined, unknown]>(
      stubOf('LEDGER', 'evicted'),
      async (instance, state) => [instance.scratch, await state.storage.get('kept')],
    );
    expect(after).toEqual([undefined, 'in storage']);
  });

  test('constructing the instance again lists the object once', async () => {
    const ids = listDurableObjectIds(namespace('LEDGER'));
    const evictedId = namespace('LEDGER').idFromName('evicted').toString();
    expect(ids.filter((id) => id === evictedId)).toHaveLength(1);
  });
});

describe('proxyIntoDurableObject', () => {
  type Sql = {
    exec(query: string, ...values: unknown[]): { toArray(): { n: number }[] };
  };
  const createTable = (_instance: unknown, state: DurableObjectState) => {
    const sql = state.storage.sql as Sql;
    sql.exec('create table if not exists proxied (n integer)');
    return {
      label: 'direct',
      async add(n: number): Promise<number> {
        sql.exec('insert into proxied (n) values (?)', n);
        return n;
      },
      async *list(): AsyncGenerator<number> {
        for (const row of sql.exec('select n from proxied order by n').toArray()) yield row.n;
      },
    };
  };

  test('runs each method inside the object and collects an async iterable', async () => {
    const table = await proxyIntoDurableObject(stubOf('LEDGER', 'proxied'), createTable);
    expect(table.label).toBe('direct');
    expect(await table.add(2)).toBe(2);
    await table.add(1);
    const seen: number[] = [];
    for await (const n of table.list()) seen.push(n);
    expect(seen).toEqual([1, 2]);
    expect(await table.list()).toEqual([1, 2]);
  });

  test('a method that throws rejects with its error', async () => {
    const table = await proxyIntoDurableObject(stubOf('LEDGER', 'proxied-throws'), () => ({
      explode(): never {
        throw new RangeError('inside the object');
      },
    }));
    const failure = await failureOf(async () => table.explode());
    expect(failure).toBeInstanceOf(RangeError);
  });

  test('the same sql used outside the object throws', async () => {
    const sql = await runInDurableObject<unknown, Sql>(
      stubOf('LEDGER', 'outside'),
      (_instance, state) => state.storage.sql as Sql,
    );
    const failure = await failureOf(async () => sql.exec('select 1 as n'));
    expect(failure.message).toContain('different Durable Object');
  });
});
