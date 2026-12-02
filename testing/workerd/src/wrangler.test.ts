import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';

import { WORKERD_COMPATIBILITY_DATE } from './workerd.ts';
import { readWranglerOptions, wranglerOptionsOf } from './wrangler.ts';

const fixture = (name: string): string =>
  new URL(`./fixtures/wrangler/${name}`, import.meta.url).pathname;

const read = (name: string) => readWranglerOptions(fixture(name), WORKERD_COMPATIBILITY_DATE);

/** Translate an inline configuration, with the shared compatibility date filled in. */
function translate(config: Record<string, unknown>) {
  return wranglerOptionsOf(
    { compatibility_date: WORKERD_COMPATIBILITY_DATE, ...config },
    'wrangler.jsonc',
    WORKERD_COMPATIBILITY_DATE,
  );
}

function failureOf(config: Record<string, unknown>): string {
  try {
    translate(config);
  } catch (failure) {
    return (failure as Error).message;
  }
  throw new Error('Expected the configuration to fail');
}

describe('a file that uses every honored and ignored key', () => {
  test('becomes the Miniflare options of each honored key', async () => {
    expect(await read('full.jsonc')).toEqual({
      compatibilityFlags: ['nodejs_compat'],
      bindings: { PUBLIC_ORIGIN: 'https://wrangler.test' },
      durableObjects: {
        COUNTER: { className: 'Counter', useSQLite: false },
        NOTEBOOK: { className: 'Notebook', useSQLite: true },
      },
      d1Databases: ['DB'],
      r2Buckets: ['BUCKET'],
      kvNamespaces: ['KV'],
      hyperdrives: { HYPERDRIVE: 'postgresql://user:password@localhost:5432/database' },
      queueProducers: { QUEUE: 'jobs' },
      queueConsumers: {
        jobs: { maxBatchSize: 1, maxBatchTimeout: 0, maxRetries: 1, deadLetterQueue: 'dead-jobs' },
      },
      serviceBindings: { AUX: 'auxiliary' },
    });
  });

  test('accepts each ignored key and contributes nothing for it', () => {
    expect(
      translate({
        $schema: 'x',
        name: 'x',
        main: 'x',
        account_id: 'x',
        workers_dev: false,
        routes: [],
        observability: {},
      }),
    ).toEqual({});
  });
});

describe('a key that is neither honored nor ignored', () => {
  test('fails and names the key', async () => {
    const failure = await rejectionOf(read('unknown-key.jsonc'));
    expect((failure as Error).message).toContain('triggers');
  });

  test('fails for a name that Object.prototype also has', () => {
    for (const key of ['constructor', 'toString', 'hasOwnProperty']) {
      expect(failureOf({ [key]: 1 })).toContain(key);
    }
  });

  test('fails for a key inside an honored section, naming its path', () => {
    expect(failureOf({ d1_databases: [{ binding: 'DB', jurisdiction: 'eu' }] })).toContain(
      'd1_databases[0].jurisdiction',
    );
    expect(failureOf({ durable_objects: { bindings: [], extra: 1 } })).toContain(
      'durable_objects.extra',
    );
    expect(failureOf({ queues: { producers: [], extra: 1 } })).toContain('queues.extra');
    expect(
      failureOf({
        durable_objects: { bindings: [{ name: 'X', class_name: 'X', script_name: 'other' }] },
        migrations: [{ tag: 'v1', new_classes: ['X'] }],
      }),
    ).toContain('durable_objects.bindings[0].script_name');
    expect(failureOf({ migrations: [{ tag: 'v1', renamed_classes: [] }] })).toContain(
      'migrations[0].renamed_classes',
    );
  });
});

describe('the compatibility date', () => {
  test('fails when it differs, naming both dates', async () => {
    const failure = await rejectionOf(read('other-date.jsonc'));
    expect((failure as Error).message).toContain('2025-01-01');
    expect((failure as Error).message).toContain(WORKERD_COMPATIBILITY_DATE);
  });

  test('fails when it is missing, naming the date it needs', async () => {
    const failure = await rejectionOf(read('no-date.jsonc'));
    expect((failure as Error).message).toContain('no compatibility_date');
    expect((failure as Error).message).toContain(WORKERD_COMPATIBILITY_DATE);
  });
});

describe('the honored keys', () => {
  test('give SQLite storage to new_sqlite_classes and key-value storage to new_classes', () => {
    expect(
      translate({
        durable_objects: {
          bindings: [
            { name: 'A', class_name: 'KeyValue' },
            { name: 'B', class_name: 'Sqlite' },
          ],
        },
        migrations: [{ tag: 'v1', new_classes: ['KeyValue'], new_sqlite_classes: ['Sqlite'] }],
      }).durableObjects,
    ).toEqual({
      A: { className: 'KeyValue', useSQLite: false },
      B: { className: 'Sqlite', useSQLite: true },
    });
  });

  test('a Durable Object class in no migration fails and names it', () => {
    expect(
      failureOf({ durable_objects: { bindings: [{ name: 'A', class_name: 'Orphan' }] } }),
    ).toContain('Orphan');
  });

  test('a variable that is not a string fails and names it', () => {
    expect(failureOf({ vars: { LIMIT: 10 } })).toContain('vars.LIMIT');
  });

  test('a hyperdrive entry without localConnectionString fails', () => {
    expect(failureOf({ hyperdrive: [{ binding: 'H', id: 'x' }] })).toContain(
      'hyperdrive[0].localConnectionString',
    );
  });

  test('a producer with a delivery delay and a service with an entrypoint keep them', () => {
    const options = translate({
      queues: { producers: [{ binding: 'Q', queue: 'jobs', delivery_delay: 5 }] },
      services: [{ binding: 'S', service: 'other', entrypoint: 'Named' }],
    });
    expect(options.queueProducers).toEqual({ Q: { queueName: 'jobs', deliveryDelay: 5 } });
    expect(options.serviceBindings).toEqual({ S: { name: 'other', entrypoint: 'Named' } });
  });
});

describe('the file', () => {
  test('must be an absolute path', async () => {
    const failure = await rejectionOf(
      readWranglerOptions('wrangler.jsonc', WORKERD_COMPATIBILITY_DATE),
    );
    expect((failure as Error).message).toContain('absolute');
  });

  test('must be wrangler.jsonc or wrangler.json, never TOML', async () => {
    const failure = await rejectionOf(
      readWranglerOptions('/somewhere/wrangler.toml', WORKERD_COMPATIBILITY_DATE),
    );
    expect((failure as Error).message).toContain('TOML');
  });

  test('that is missing fails and names the path', async () => {
    const failure = await rejectionOf(read('missing.jsonc'));
    expect((failure as Error).message).toContain('missing.jsonc');
  });
});
