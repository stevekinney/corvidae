import { expect, spyOn, test } from 'bun:test';
import { Miniflare } from 'miniflare';

import { rejectionOf } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

import { readD1Migrations } from './d1-migrations.ts';
import { applyD1Migrations } from './runtime.ts';
import {
  startWorker,
  withWorker,
  type WorkerBindings,
  type WorkerLogEntry,
  type WorkerOptions,
} from './workerd.ts';

const entry = new URL('./fixture-worker.ts', import.meta.url).pathname;
const assets = new URL('./fixtures', import.meta.url).pathname;
const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;

const auxiliaryWorkers = {
  auxiliary: { entry: fixture('auxiliary-worker.ts'), bindings: { GREETING: 'hello' } },
} satisfies WorkerOptions['auxiliaryWorkers'];
const stubbedOutbound = (request: Request) =>
  new Response(`stubbed ${new URL(request.url).pathname}`);

async function responseText(response: Promise<{ text(): Promise<string> }>): Promise<string> {
  const resolved = await response;
  return resolved.text();
}

test('runs a bundled Worker with platform bindings', async () => {
  const outboundService = (request: Request) =>
    new Response(`stubbed ${new URL(request.url).pathname}`);
  await withWorker(
    {
      entry,
      assets,
      durableObjects: { COUNTER: 'Counter' },
      d1Databases: ['DB'],
      r2Buckets: ['BUCKET'],
      hyperdrives: { HYPERDRIVE: 'postgresql://user:password@localhost:5432/database' },
      outboundService,
    },
    async ({
      dispatchFetch,
      getD1Database,
      getDurableObjectNamespace,
      getR2Bucket,
      outboundService: boundService,
    }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/'))).toBe('round trip');
      expect(await responseText(dispatchFetch('https://fixture.test/durable'))).toBe('1');
      expect(await responseText(dispatchFetch('https://fixture.test/durable'))).toBe('2');
      expect(await responseText(dispatchFetch('https://fixture.test/d1'))).toBe('stored');
      expect(await responseText(dispatchFetch('https://fixture.test/r2'))).toBe('stored');
      expect(await responseText(dispatchFetch('https://fixture.test/async-local-storage'))).toBe(
        'carried',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/outbound'))).toBe(
        'stubbed /fixture',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/hyperdrive'))).toStartWith(
        'postgresql://',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/asset'))).toBe(
        'asset response\n',
      );
      expect(await getD1Database('DB')).toBeDefined();
      expect(await getDurableObjectNamespace('COUNTER')).toBeDefined();
      expect(await getR2Bucket('BUCKET')).toBeDefined();
      expect(boundService).toBe(outboundService);
    },
  );
});

test('disposes Miniflare when the callback throws', async () => {
  const failure = new Error('callback failure');
  const dispose = spyOn(Miniflare.prototype, 'dispose');
  const outcome = await withWorker({ entry }, async () => {
    throw failure;
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome).toBe(failure);
  expect(dispose).toHaveBeenCalledTimes(1);
  dispose.mockRestore();
});

test('binds plain-text variables into the Worker environment', async () => {
  await withWorker(
    { entry, bindings: { PUBLIC_ORIGIN: 'https://example.test' } },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/variable'))).toBe(
        'https://example.test',
      );
    },
  );
});

test('leaves the variable unbound when no bindings are given', async () => {
  await withWorker({ entry }, async ({ dispatchFetch }) => {
    expect(await responseText(dispatchFetch('https://fixture.test/variable'))).toBe('unbound');
  });
});

const runtimeModulesEntry = new URL('./fixtures/runtime-modules-worker.ts', import.meta.url)
  .pathname;

test('runs SQL in a Durable Object declared with useSQLite', async () => {
  await withWorker(
    {
      entry: runtimeModulesEntry,
      durableObjects: { SQL_OBJECT: { className: 'SqlObject', useSQLite: true } },
    },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/sql'))).toBe('1');
    },
  );
});

test('bundles a Worker that imports cloudflare:workers and calls an RPC method', async () => {
  await withWorker(
    {
      entry: runtimeModulesEntry,
      durableObjects: { RPC_OBJECT: 'Calculator' },
    },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/rpc'))).toBe('5');
    },
  );
});

test('binds KV, a queue consumer and an auxiliary Worker', async () => {
  await withWorker(
    {
      entry,
      kvNamespaces: ['KV'],
      queueProducers: { QUEUE: 'jobs' },
      queueConsumers: { jobs: { maxBatchSize: 1, maxBatchTimeout: 0 } },
      serviceBindings: { AUX: 'auxiliary' },
      auxiliaryWorkers,
      outboundService: stubbedOutbound,
    },
    async ({ dispatchFetch, getKVNamespace }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/kv'))).toBe('stored');
      expect(await getKVNamespace('KV')).toBeDefined();
      expect(await responseText(dispatchFetch('https://fixture.test/auxiliary'))).toBe(
        'hello via stubbed /from-auxiliary',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/enqueue?value=sent'))).toBe(
        'queued',
      );
      // The message reaches the Worker's queue handler, which stores its text in KV.
      await waitUntil(
        async () => (await responseText(dispatchFetch('https://fixture.test/consumed'))) === 'sent',
        { message: 'the queue handler to store the message' },
      );
    },
  );
});

test('honors every key of a wrangler file', async () => {
  await withWorker(
    {
      entry,
      wrangler: fixture('wrangler/full.jsonc'),
      auxiliaryWorkers,
      outboundService: stubbedOutbound,
    },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/variable'))).toBe(
        'https://wrangler.test',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/durable'))).toBe('1');
      // Notebook is in new_sqlite_classes, so ctx.storage.sql works.
      expect(await responseText(dispatchFetch('https://fixture.test/sql'))).toBe('1');
      expect(await responseText(dispatchFetch('https://fixture.test/d1'))).toBe('stored');
      expect(await responseText(dispatchFetch('https://fixture.test/r2'))).toBe('stored');
      expect(await responseText(dispatchFetch('https://fixture.test/kv'))).toBe('stored');
      expect(await responseText(dispatchFetch('https://fixture.test/hyperdrive'))).toStartWith(
        'postgresql://',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/auxiliary'))).toBe(
        'hello via stubbed /from-auxiliary',
      );
      await responseText(dispatchFetch('https://fixture.test/enqueue?value=from-wrangler'));
      await waitUntil(
        async () =>
          (await responseText(dispatchFetch('https://fixture.test/consumed'))) === 'from-wrangler',
        { message: 'the queue handler the wrangler file configured to store the message' },
      );
    },
  );
});

test('an option passed directly wins over the wrangler file', async () => {
  await withWorker(
    {
      entry,
      wrangler: fixture('wrangler/full.jsonc'),
      auxiliaryWorkers,
      bindings: { PUBLIC_ORIGIN: 'https://explicit.test' },
    },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/variable'))).toBe(
        'https://explicit.test',
      );
      // The options the file supplies and the call does not are still the file's.
      expect(await responseText(dispatchFetch('https://fixture.test/d1'))).toBe('stored');
    },
  );
});

test('applies a directory of D1 migrations once', async () => {
  const migrations = await readD1Migrations(fixture('migrations'));
  expect(migrations.map(({ name }) => name)).toEqual([
    '0001_create_notes.sql',
    '0002_audit_notes.sql',
  ]);
  await withWorker({ entry, d1Databases: ['DB'] }, async ({ getD1Database }) => {
    const database = await getD1Database('DB');
    expect(await applyD1Migrations(database, migrations)).toEqual([
      '0001_create_notes.sql',
      '0002_audit_notes.sql',
    ]);
    // The second run finds both in the table and applies nothing.
    expect(await applyD1Migrations(database, migrations)).toEqual([]);
    const recorded = await database.prepare('select name from d1_migrations order by id').all();
    expect(recorded.results).toEqual([
      { name: '0001_create_notes.sql' },
      { name: '0002_audit_notes.sql' },
    ]);
    // The seeded note and the trigger the second file created: a new note is audited.
    await database.prepare('insert into notes (body) values (?)').bind('second').run();
    const audited = await database.prepare('select note_id, kind from audit order by rowid').all();
    expect(audited.results).toEqual([
      { note_id: 2, kind: 'text' },
      { note_id: 2, kind: 'inserted' },
    ]);
    const notes = await database.prepare('select body from notes order by id').all();
    expect(notes.results).toEqual([{ body: 'first; seeded' }, { body: 'second' }]);
  });
});

/**
 * The Worker's entries once one holds each of `messages`. Every test reads `logs()` through this,
 * because a line may arrive after the response of the request that logged it.
 */
async function logsOnceSeen(
  bindings: Pick<WorkerBindings, 'logs'>,
  ...messages: string[]
): Promise<readonly WorkerLogEntry[]> {
  await waitUntil(
    () => messages.every((part) => bindings.logs().some(({ message }) => message.includes(part))),
    { message: `the Worker to log ${messages.join(', ')}` },
  );
  return bindings.logs();
}

const fromEveryLevel = ['from log', 'from info', 'from warn', 'from error', 'from debug'];

async function request(bindings: WorkerBindings, path: string): Promise<void> {
  expect(await responseText(bindings.dispatchFetch(`https://fixture.test${path}`))).toBe('logged');
}

test('captures what the Worker logs, in a new array on each read', async () => {
  await withWorker({ entry }, async (bindings) => {
    await request(bindings, '/log?message=marker');

    const first = await logsOnceSeen(bindings, 'marker');

    expect(first).toContainEqual({ level: 'log', message: 'marker' });
    expect(await logsOnceSeen(bindings)).not.toBe(first);
  });
});

test('keeps two messages of one request in the order they were logged', async () => {
  await withWorker({ entry }, async (bindings) => {
    await request(bindings, '/log?message=first+marker&message=second+marker');

    const entries = await logsOnceSeen(bindings, 'first marker', 'second marker');

    expect(entries.map(({ message }) => message)).toEqual(['first marker', 'second marker']);
  });
});

test('gives each console method its own level', async () => {
  await withWorker({ entry }, async (bindings) => {
    await request(bindings, '/log-levels');

    const entries = await logsOnceSeen(bindings, ...fromEveryLevel);

    // No order is asserted: Miniflare promises none across its two streams.
    expect(entries).toHaveLength(5);
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      expect(entries).toContainEqual({ level, message: `from ${level}` });
    }
  });
});

test('keeps a message with a newline, and an error with its stack, as one entry each', async () => {
  await withWorker({ entry }, async (bindings) => {
    await request(bindings, '/log?message=first+line%0Asecond+line');
    await request(bindings, '/log-error');

    const entries = await logsOnceSeen(bindings, 'second line', 'Error: x');

    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual({ level: 'log', message: 'first line\nsecond line' });
    const failure = entries.find(({ level }) => level === 'error');
    expect(failure?.message).toContain('Error: x');
    expect(failure?.message).toMatch(/\n\s+at /);
  });
});

test('clearLogs empties the buffer and capture goes on', async () => {
  await withWorker({ entry }, async (bindings) => {
    await request(bindings, '/log?message=before+clearing');
    await logsOnceSeen(bindings, 'before clearing');

    bindings.clearLogs();

    expect(await logsOnceSeen(bindings)).toEqual([]);
    await request(bindings, '/log?message=after+clearing');
    expect(await logsOnceSeen(bindings, 'after clearing')).toEqual([
      { level: 'log', message: 'after clearing' },
    ]);
  });
});

test('echoes each entry to the test process, warn and error through console.error', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  try {
    await withWorker({ entry }, async (bindings) => {
      await request(bindings, '/log-levels');
      await logsOnceSeen(bindings, ...fromEveryLevel);
    });

    const printed = (spy: typeof log) =>
      spy.mock.calls.map(([message]) => String(message)).toSorted();
    expect(printed(log)).toEqual(['from debug', 'from info', 'from log']);
    expect(printed(error)).toEqual(['from error', 'from warn']);
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
});

test('a value is looked for only after a sentinel logged behind it has arrived', async () => {
  await withWorker({ entry }, async (bindings) => {
    await request(bindings, '/log?message=token-1234&message=sentinel');

    const entries = await logsOnceSeen(bindings, 'sentinel');

    expect(entries.some(({ message }) => message.includes('token-1234'))).toBe(true);
  });
});

test('drops the entries when the worker is disposed', async () => {
  const worker = await startWorker({ entry });
  try {
    await request(worker, '/log?message=marker');
    await logsOnceSeen(worker, 'marker');
  } finally {
    await worker.dispose();
  }

  expect(await logsOnceSeen(worker)).toEqual([]);
});

const plainEntry = fixture('plain-worker.ts');
const nodeImportEntry = fixture('node-import-worker.ts');

async function answer(options: WorkerOptions): Promise<string> {
  return withWorker(options, ({ dispatchFetch }) =>
    responseText(dispatchFetch('https://fixture.test/')),
  );
}

test('runs the Worker on the compatibility date it is given', async () => {
  const failure = await rejectionOf(answer({ entry: plainEntry, compatibilityDate: '2999-01-01' }));
  // workerd refuses a date past its own build, and names the date it was handed.
  expect((failure as Error).message).toContain('2999-01-01');
});

test('adds nodejs_compat unless the flags are exact', async () => {
  expect(await answer({ entry: nodeImportEntry })).toBe('node');
  expect(await answer({ entry: nodeImportEntry, compatibilityFlags: ['nodejs_compat'] })).toBe(
    'node',
  );
  expect(
    await answer({
      entry: nodeImportEntry,
      compatibilityFlags: ['nodejs_compat'],
      exactCompatibilityFlags: true,
    }),
  ).toBe('node');
});

test('runs with exactly the flags it is given, so a flag the Worker needs and lacks fails it', async () => {
  // From 2026-08-04 workerd turns `nodejs_compat` on by default, so a flag the Worker lacks only
  // fails it on an earlier date.
  const failure = await rejectionOf(
    answer({
      entry: nodeImportEntry,
      compatibilityDate: '2026-08-03',
      compatibilityFlags: [],
      exactCompatibilityFlags: true,
    }),
  );
  expect((failure as Error).message).toContain('node:async_hooks');
});

test('runs a Worker that needs no flag with no flag at all', async () => {
  // The bundle's `require` banner imports `node:module`, which only `nodejs_compat` provides, so
  // a Worker started without the flag must not carry it.
  expect(await answer({ entry: plainEntry, exactCompatibilityFlags: true })).toBe('plain');
});
