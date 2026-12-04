import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { trackPostgresPool } from './postgres-server.ts';

/**
 * A pool shaped like `pg`'s: `end()` resolves once it has asked each client to end, and each
 * client emits `end` later, when its socket closes. The test closes the sockets by hand.
 */
class FakePool extends EventEmitter {
  readonly clients: EventEmitter[] = [];
  open(): EventEmitter {
    const client = new EventEmitter();
    this.clients.push(client);
    this.emit('connect', client);
    return client;
  }
  async end(): Promise<void> {}
}

describe('trackPostgresPool', () => {
  test('ends only after every connection the pool opened has closed (the 57P01 teardown race)', async () => {
    const tracked = trackPostgresPool(new FakePool());
    const [first, second] = [tracked.pool.open(), tracked.pool.open()];
    let ended = false;
    const ending = tracked.end().then(() => {
      ended = true;
    });

    // pg's own end has resolved, but neither socket has closed: stopping the cluster now is the race.
    await Promise.resolve();
    await Promise.resolve();
    expect(ended).toBe(false);

    first.emit('end');
    await Promise.resolve();
    expect(ended).toBe(false);

    second.emit('end');
    await ending;
    expect(ended).toBe(true);
  });

  test('a connection that closed before the end is not waited on again', async () => {
    const tracked = trackPostgresPool(new FakePool());
    tracked.pool.open().emit('end');
    await tracked.end();
  });

  test('disposal ends the pool the same way', async () => {
    const tracked = trackPostgresPool(new FakePool());
    const client = tracked.pool.open();
    let disposed = false;
    const disposing = tracked[Symbol.asyncDispose]().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(disposed).toBe(false);
    client.emit('end');
    await disposing;
    expect(disposed).toBe(true);
  });
});
