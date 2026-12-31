/**
 * What the adapter reports when it has no connection to the server, over a scripted pool. The errors
 * are the ones `pg` 8 gave against a real server; `postgres-lost-connection.integration.test.ts`
 * drops real connections.
 */
import { EventEmitter } from 'node:events';

import { type PostgresPool } from '@lostgradient/storage/sql';
import { bytes as encode } from '@lostgradient/storage/testing';
import { describe, expect, it } from 'bun:test';

import { PostgresStorage } from './postgres.ts';

const coded = (code: string, message = `the driver said ${code}`) =>
  Object.assign(new Error(message), { code });

/** A pool that fails with `failure` once `armed`: to connect, or at the statement `failsAt`. */
function failingPool(failure: unknown, failsAt: 'connect' | 'BEGIN' | 'COMMIT' = 'connect') {
  const releases: unknown[] = [];
  const clients: EventEmitter[] = [];
  const state = { armed: false };
  const pool: PostgresPool = {
    async query() {
      if (state.armed) throw failure;
      return { rows: [{ collation: 'C' }] };
    },
    async connect() {
      if (state.armed && failsAt === 'connect') throw failure;
      const client = Object.assign(new EventEmitter(), {
        query: async (sql: string) => {
          if (state.armed && sql.startsWith(failsAt)) throw failure;
          return { rows: [] };
        },
        release: (error?: unknown) => void releases.push(error),
      });
      clients.push(client);
      return client;
    },
    end: async () => {},
  };
  return { pool, state, releases, clients };
}

async function armed(...values: Parameters<typeof failingPool>) {
  const scripted = failingPool(...values);
  const storage = new PostgresStorage({
    pool: scripted.pool,
    serializationRetry: { delay: async () => {} },
  });
  await storage.has('__setup__');
  scripted.releases.length = 0;
  scripted.clients.length = 0;
  scripted.state.armed = true;
  return { ...scripted, storage };
}

const write = (storage: PostgresStorage) =>
  storage.conditionalBatch(
    [{ key: 'a', expectedValue: null }],
    [{ type: 'put', key: 'a', value: encode('v') }],
  );

const writeBatch = (storage: PostgresStorage) =>
  storage.batch([{ type: 'put', key: 'a', value: encode('v') }]);

const failureOf = (work: Promise<unknown>) => work.catch((error: unknown) => error);

const LOST: ReadonlyArray<readonly [string, Error]> = [
  ['08000 connection exception', coded('08000')],
  ['08001 cannot establish the connection', coded('08001')],
  ['08003 connection does not exist', coded('08003')],
  ['08004 server rejected the connection', coded('08004')],
  ['08006 connection failure', coded('08006')],
  ['08007 outcome of the transaction unknown', coded('08007')],
  ['57P01 server shutting down or backend terminated', coded('57P01')],
  ['57P02 server crashed', coded('57P02')],
  ['57P03 server not accepting connections yet', coded('57P03')],
  ['57P05 idle session ended by the server', coded('57P05')],
  ['53300 too many connections', coded('53300')],
  ['ECONNREFUSED', coded('ECONNREFUSED')],
  ['ECONNRESET', coded('ECONNRESET')],
  ['ECONNABORTED', coded('ECONNABORTED')],
  ['EPIPE', coded('EPIPE')],
  ['ETIMEDOUT', coded('ETIMEDOUT')],
  ['ENOTFOUND', coded('ENOTFOUND')],
  ['EAI_AGAIN', coded('EAI_AGAIN')],
  ['EHOSTUNREACH', coded('EHOSTUNREACH')],
  ['ENETUNREACH', coded('ENETUNREACH')],
  ['ENETDOWN', coded('ENETDOWN')],
  ['a closed socket', new Error('Connection terminated unexpectedly')],
  ['a connect timeout', new Error('Connection terminated due to connection timeout')],
  ['a pool with no connection to give', new Error('timeout exceeded when trying to connect')],
  [
    'a client whose connection failed earlier',
    new Error('Client has encountered a connection error and is not queryable'),
  ],
];

const OWN: ReadonlyArray<readonly [string, Error]> = [
  ['42P01 undefined table', coded('42P01')],
  ['42601 syntax error', coded('42601')],
  ['23505 unique constraint', coded('23505')],
  ['23514 check constraint', coded('23514')],
  ['3D000 no such database', coded('3D000')],
  ['28P01 wrong password', coded('28P01')],
  ['53100 disk full', coded('53100')],
  ['57014 statement canceled', coded('57014')],
  ['25P04 transaction timeout', coded('25P04')],
  ['57P04 database dropped', coded('57P04')],
  ['08P01 protocol violation', coded('08P01')],
  ['a pool its owner ended', new Error('Cannot use a pool after calling end on the pool')],
];

describe('PostgresStorage without a connection', () => {
  it.each(LOST)('reports %s as STORAGE_UNAVAILABLE, caused by it', async (_label, failure) => {
    for (const run of [
      (storage: PostgresStorage) => storage.get('a'),
      (storage: PostgresStorage) => storage.put('a', encode('v')),
      write,
    ]) {
      const { storage } = await armed(failure);
      const thrown = await failureOf(run(storage));
      expect(thrown).toMatchObject({ name: 'StorageUnavailableError', cause: failure });
      expect(thrown).toHaveProperty('code', 'STORAGE_UNAVAILABLE');
      expect(thrown).toHaveProperty('message', expect.stringContaining(failure.message));
    }
  });

  it.each(OWN)('leaves %s as its own error', async (_label, failure) => {
    for (const failsAt of ['connect', 'BEGIN'] as const) {
      const { storage } = await armed(failure, failsAt);
      expect(await failureOf(write(storage))).toBe(failure);
    }
  });

  it.each(['40001', '40P01'])('leaves a transaction abort (%s) its own error', async (code) => {
    const failure = coded(code);
    const { storage } = await armed(failure, 'COMMIT');
    expect(await failureOf(writeBatch(storage))).toBe(failure);
  });

  it('writes nothing again when the connection is lost at the commit', async () => {
    const { storage, clients } = await armed(coded('57P01'), 'COMMIT');
    expect(await failureOf(writeBatch(storage))).toHaveProperty('code', 'STORAGE_UNAVAILABLE');
    expect(clients).toHaveLength(1);
  });

  it('gives a lost connection back to be closed, and any other to be used again', async () => {
    const failure = coded('57P01');
    const lost = await armed(failure, 'BEGIN');
    await write(lost.storage).catch(() => undefined);
    expect(lost.releases).toEqual([failure]);

    const mistaken = await armed(coded('42P01'), 'BEGIN');
    await write(mistaken.storage).catch(() => undefined);
    expect(mistaken.releases).toEqual([undefined]);
  });

  it('takes the error event of a connection it holds, and stops listening once done', async () => {
    const kept = await armed(coded('57P01'));
    kept.state.armed = false;
    await write(kept.storage);
    expect(kept.clients[0]!.listenerCount('error')).toBe(0);

    const lost = await armed(coded('57P01'), 'COMMIT');
    await failureOf(writeBatch(lost.storage));
    // The socket closes after the statement failed, when nobody else listens.
    expect(() => lost.clients[0]!.emit('error', new Error('late'))).not.toThrow();
  });
});
