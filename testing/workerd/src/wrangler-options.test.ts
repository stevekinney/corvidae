import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';

import { WORKERD_COMPATIBILITY_DATE } from './workerd.ts';
import { wranglerOptionsOf } from './wrangler-options.ts';
import { readWranglerOptions } from './wrangler.ts';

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

describe('a name that Object.prototype also has', () => {
  // `Bun.JSONC.parse` defines `__proto__` as an own key, as a file on disk does; an object literal
  // would set the prototype instead.
  const configuration = (): Record<string, unknown> =>
    Bun.JSONC.parse(`{
      "vars": { "__proto__": "var-value", "constructor": "var-constructor", "OTHER": "kept" },
      "migrations": [{ "tag": "v1", "new_classes": ["Counter"] }],
      "durable_objects": {
        "bindings": [
          { "name": "__proto__", "class_name": "Counter" },
          { "name": "constructor", "class_name": "Counter" },
          { "name": "COUNTER", "class_name": "Counter" }
        ]
      },
      "hyperdrive": [
        { "binding": "__proto__", "localConnectionString": "postgresql://proto" },
        { "binding": "HYPERDRIVE", "localConnectionString": "postgresql://kept" }
      ],
      "queues": {
        "producers": [
          { "binding": "__proto__", "queue": "proto-queue" },
          { "binding": "constructor", "queue": "constructor-queue", "delivery_delay": 3 },
          { "binding": "QUEUE", "queue": "kept-queue" }
        ],
        "consumers": [
          { "queue": "__proto__", "max_retries": 2 },
          { "queue": "constructor", "max_batch_size": 4 },
          { "queue": "kept-queue" }
        ]
      },
      "services": [
        { "binding": "__proto__", "service": "proto-service" },
        { "binding": "constructor", "service": "constructor-service", "entrypoint": "Named" },
        { "binding": "AUX", "service": "kept-service" }
      ]
    }`) as Record<string, unknown>;

  /** The own value under `name`, which a read through `[]` could answer from the prototype. */
  const own = (record: object | undefined, name: string): unknown =>
    record === undefined ? undefined : Object.getOwnPropertyDescriptor(record, name)?.value;

  test('is carried by name in every record and corrupts nothing', () => {
    const options = translate(configuration());

    expect(Object.keys(options.bindings ?? {}).toSorted()).toEqual([
      'OTHER',
      '__proto__',
      'constructor',
    ]);
    expect(own(options.bindings, '__proto__')).toBe('var-value');
    expect(own(options.bindings, 'constructor')).toBe('var-constructor');
    expect(own(options.bindings, 'OTHER')).toBe('kept');

    expect(Object.keys(options.durableObjects ?? {}).toSorted()).toEqual([
      'COUNTER',
      '__proto__',
      'constructor',
    ]);
    expect(own(options.durableObjects, '__proto__')).toEqual({
      className: 'Counter',
      useSQLite: false,
    });
    expect(Object.hasOwn(options.durableObjects ?? {}, 'className')).toBe(false);

    expect(Object.keys(options.hyperdrives ?? {}).toSorted()).toEqual(['HYPERDRIVE', '__proto__']);
    expect(own(options.hyperdrives, '__proto__')).toBe('postgresql://proto');
    expect(own(options.hyperdrives, 'HYPERDRIVE')).toBe('postgresql://kept');

    expect(Object.keys(options.queueProducers ?? {}).toSorted()).toEqual([
      'QUEUE',
      '__proto__',
      'constructor',
    ]);
    expect(own(options.queueProducers, '__proto__')).toBe('proto-queue');
    expect(own(options.queueProducers, 'constructor')).toEqual({
      queueName: 'constructor-queue',
      deliveryDelay: 3,
    });
    expect(own(options.queueProducers, 'QUEUE')).toBe('kept-queue');

    expect(Object.keys(options.queueConsumers ?? {}).toSorted()).toEqual([
      '__proto__',
      'constructor',
      'kept-queue',
    ]);
    expect(own(options.queueConsumers, '__proto__')).toEqual({ maxRetries: 2 });
    expect(own(options.queueConsumers, 'constructor')).toEqual({ maxBatchSize: 4 });
    expect(Object.hasOwn(options.queueConsumers ?? {}, 'maxRetries')).toBe(false);

    expect(Object.keys(options.serviceBindings ?? {}).toSorted()).toEqual([
      'AUX',
      '__proto__',
      'constructor',
    ]);
    expect(own(options.serviceBindings, '__proto__')).toBe('proto-service');
    expect(own(options.serviceBindings, 'constructor')).toEqual({
      name: 'constructor-service',
      entrypoint: 'Named',
    });
    expect(own(options.serviceBindings, 'AUX')).toBe('kept-service');

    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as Record<string, unknown>)['className']).toBeUndefined();
  });

  test('survives the spread that hands a record to Miniflare', () => {
    const handed = { ...translate(configuration()).bindings };
    expect(Object.hasOwn(handed, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(handed)).toBe(Object.prototype);
  });
});
