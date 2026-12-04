import { AsyncLocalStorage } from 'node:async_hooks';

import { gates, settled } from './fixtures/handler-gates.ts';

type DurableObjectState = {
  storage: {
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
    sql: { exec(query: string): { toArray(): { total: number }[] } };
  };
};

type Statement = {
  bind(...values: unknown[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> };
  run(): Promise<unknown>;
  first<T>(): Promise<T | null>;
};

type Environment = {
  ASSETS: { fetch(request: Request): Promise<Response> };
  COUNTER: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  NOTEBOOK: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  DB: { prepare(query: string): Statement };
  BUCKET: {
    put(key: string, value: string): Promise<unknown>;
    get(key: string): Promise<{ text(): Promise<string> } | null>;
  };
  KV: {
    put(key: string, value: string): Promise<unknown>;
    get(key: string): Promise<string | null>;
  };
  QUEUE: { send(body: unknown): Promise<unknown> };
  AUX: { fetch(request: Request): Promise<Response> };
  HYPERDRIVE: { connectionString: string };
  PUBLIC_ORIGIN?: string;
};

type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };

/** What a queue message's body asks the fixture's `queue` handler to do. */
type QueueBody = 'ack' | 'retry' | 'leave' | { record: string };

type QueueMessage = {
  body: QueueBody;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
};

const context = new AsyncLocalStorage<string>();

export class Counter {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(): Promise<Response> {
    const count = Number((await this.state.storage.get('count')) ?? 0) + 1;
    await this.state.storage.put('count', count);
    return new Response(String(count));
  }
}

/** A SQLite-backed class: `ctx.storage.sql` needs `useSQLite`, or `new_sqlite_classes` in a wrangler file. */
export class Notebook {
  constructor(private readonly state: DurableObjectState) {}

  fetch(): Response {
    const { sql } = this.state.storage;
    sql.exec('create table if not exists notes (value text)');
    sql.exec("insert into notes (value) values ('written')");
    return new Response(
      String(sql.exec('select count(*) as total from notes').toArray()[0]?.total),
    );
  }
}

export default {
  async fetch(request: Request, environment: Environment, executionContext?: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === '/durable') {
      return environment.COUNTER.get(environment.COUNTER.idFromName('fixture')).fetch(request);
    }
    if (url.pathname === '/sql') {
      return environment.NOTEBOOK.get(environment.NOTEBOOK.idFromName('fixture')).fetch(request);
    }
    if (url.pathname === '/d1') {
      await environment.DB.prepare('create table if not exists fixture (value text)').run();
      await environment.DB.prepare('insert into fixture (value) values (?)').bind('stored').run();
      const row = await environment.DB.prepare('select value from fixture limit 1').first<{
        value: string;
      }>();
      return new Response(row?.value);
    }
    if (url.pathname === '/r2') {
      await environment.BUCKET.put('fixture', 'stored');
      const object = await environment.BUCKET.get('fixture');
      return new Response(await object?.text());
    }
    if (url.pathname === '/kv') {
      await environment.KV.put('fixture', 'stored');
      return new Response((await environment.KV.get('fixture')) ?? 'missing');
    }
    if (url.pathname === '/consumed') {
      return new Response((await environment.KV.get('consumed')) ?? 'nothing yet');
    }
    if (url.pathname === '/enqueue') {
      await environment.QUEUE.send({ record: url.searchParams.get('value') ?? 'sent' });
      return new Response('queued');
    }
    if (url.pathname === '/auxiliary') {
      return environment.AUX.fetch(new Request('https://auxiliary.test/'));
    }
    if (url.pathname === '/wait-until') {
      // Each promise settles when its gate opens, so a test decides when and in what order.
      for (const [name, gate] of Object.entries(gates)) {
        executionContext?.waitUntil(gate.promise.then(() => void settled.push(name)));
      }
      return new Response('registered');
    }
    if (url.pathname === '/async-local-storage') {
      return context.run('carried', async () => {
        await Promise.resolve();
        return new Response(context.getStore());
      });
    }
    if (url.pathname === '/outbound') return fetch('https://upstream.test/fixture');
    if (url.pathname === '/hyperdrive')
      return new Response(environment.HYPERDRIVE.connectionString);
    if (url.pathname === '/variable') return new Response(environment.PUBLIC_ORIGIN ?? 'unbound');
    if (url.pathname === '/asset')
      return environment.ASSETS.fetch(new Request('https://assets.test/fixture.txt'));
    /* eslint-disable no-console -- the log tests read what these routes write. */
    if (url.pathname === '/log') {
      for (const message of url.searchParams.getAll('message')) console.log(message);
      return new Response('logged');
    }
    if (url.pathname === '/log-levels') {
      console.log('from log');
      console.info('from info');
      console.warn('from warn');
      console.error('from error');
      console.debug('from debug');
      return new Response('logged');
    }
    if (url.pathname === '/log-error') {
      console.error(new Error('x'));
      return new Response('logged');
    }
    /* eslint-enable no-console */
    return new Response('round trip');
  },

  /** Record the run in D1: the cron that fired, and when. */
  async scheduled(
    controller: { cron: string; scheduledTime: number },
    environment: Environment,
  ): Promise<void> {
    await environment.DB.prepare(
      'create table if not exists runs (cron text, scheduled_time integer)',
    ).run();
    await environment.DB.prepare('insert into runs (cron, scheduled_time) values (?, ?)')
      .bind(controller.cron, controller.scheduledTime)
      .run();
  },

  /**
   * Ack a message that says `ack`, retry one that says `retry` after thirty seconds, leave `leave`
   * alone, and store the text of a `{ record }` message in KV.
   */
  async queue(batch: { messages: QueueMessage[] }, environment: Environment): Promise<void> {
    for (const message of batch.messages) {
      if (message.body === 'ack') message.ack();
      else if (message.body === 'retry') message.retry({ delaySeconds: 30 });
      else if (typeof message.body === 'object') {
        await environment.KV.put('consumed', message.body.record);
      }
    }
  },
};
