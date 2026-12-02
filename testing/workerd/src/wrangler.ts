import { isAbsolute } from 'node:path';

import type {
  DurableObjectBinding,
  QueueConsumerOptions,
  QueueProducer,
  ServiceBinding,
} from './workerd.ts';

/** The Miniflare options a `wrangler` file supplies. */
export type WranglerOptions = {
  compatibilityFlags?: string[];
  bindings?: Record<string, string>;
  durableObjects?: Record<string, DurableObjectBinding>;
  d1Databases?: string[];
  r2Buckets?: string[];
  kvNamespaces?: string[];
  hyperdrives?: Record<string, string>;
  queueProducers?: Record<string, QueueProducer>;
  queueConsumers?: Record<string, QueueConsumerOptions>;
  serviceBindings?: Record<string, ServiceBinding>;
};

/** Keys that are accepted and have no effect: the suite is the entry, and routing is not run. */
const IGNORED_KEYS = new Set([
  '$schema',
  'name',
  'main',
  'account_id',
  'workers_dev',
  'routes',
  'observability',
]);

const HONORED_KEYS = new Set([
  'compatibility_date',
  'compatibility_flags',
  'vars',
  'durable_objects',
  'migrations',
  'd1_databases',
  'r2_buckets',
  'kv_namespaces',
  'hyperdrive',
  'queues',
  'services',
]);

class WranglerError extends Error {
  constructor(file: string, message: string) {
    super(`${file}: ${message}`);
    this.name = 'WranglerError';
  }
}

type Fail = (message: string) => never;

function recordAt(value: unknown, where: string, fail: Fail): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail(`${where} must be an object`);
  }
  return value as Record<string, unknown>;
}

function listAt(value: unknown, where: string, fail: Fail): unknown[] {
  if (!Array.isArray(value)) return fail(`${where} must be an array`);
  return value;
}

function stringAt(value: unknown, where: string, fail: Fail): string {
  if (typeof value !== 'string' || value === '') return fail(`${where} must be a non-empty string`);
  return value;
}

function numberAt(value: unknown, where: string, fail: Fail): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return fail(`${where} must be a number`);
  return value;
}

/**
 * Read the entries of one honored list. Each entry is an object whose keys are `read` (the
 * honored ones) or `identity` (accepted and ignored: names and ids that locate a remote
 * resource). Any other key fails and is named.
 */
function entriesAt(
  value: unknown,
  where: string,
  keys: { read: readonly string[]; identity?: readonly string[] },
  fail: Fail,
): Record<string, unknown>[] {
  const allowed = new Set([...keys.read, ...(keys.identity ?? [])]);
  return listAt(value, where, fail).map((entry, index) => {
    const item = recordAt(entry, `${where}[${index}]`, fail);
    for (const key of Object.keys(item)) {
      if (!allowed.has(key)) fail(`${where}[${index}].${key} is not supported`);
    }
    return item;
  });
}

function compatibilityOf(
  config: Record<string, unknown>,
  required: string,
  fail: Fail,
): string[] | undefined {
  const date: unknown = config['compatibility_date'];
  if (date !== required) {
    const named =
      date === undefined ? 'no compatibility_date' : `compatibility_date ${JSON.stringify(date)}`;
    return fail(
      `has ${named}, but @lostgradient/workerd-testing runs every Worker on compatibility date ${required}. Set compatibility_date to ${required}.`,
    );
  }
  const flags = config['compatibility_flags'];
  if (flags === undefined) return undefined;
  return listAt(flags, 'compatibility_flags', fail).map((flag, index) =>
    stringAt(flag, `compatibility_flags[${index}]`, fail),
  );
}

function varsOf(value: unknown, fail: Fail): Record<string, string> {
  const vars = recordAt(value, 'vars', fail);
  const bindings: Record<string, string> = {};
  for (const [name, variable] of Object.entries(vars)) {
    if (typeof variable !== 'string') {
      fail(`vars.${name} must be a string: only plain-text variables are supported`);
    }
    bindings[name] = variable;
  }
  return bindings;
}

/** Class names that each kind of migration creates, in the order `migrations` lists them. */
function storageOfClasses(value: unknown, fail: Fail): Map<string, boolean> {
  const storage = new Map<string, boolean>();
  const migrations = entriesAt(
    value,
    'migrations',
    { read: ['tag', 'new_classes', 'new_sqlite_classes'] },
    fail,
  );
  migrations.forEach((migration, index) => {
    stringAt(migration['tag'], `migrations[${index}].tag`, fail);
    for (const [key, sqlite] of [
      ['new_classes', false],
      ['new_sqlite_classes', true],
    ] as const) {
      const names = migration[key];
      if (names === undefined) continue;
      listAt(names, `migrations[${index}].${key}`, fail).forEach((name, position) => {
        storage.set(stringAt(name, `migrations[${index}].${key}[${position}]`, fail), sqlite);
      });
    }
  });
  return storage;
}

function durableObjectsOf(
  config: Record<string, unknown>,
  fail: Fail,
): Record<string, DurableObjectBinding> | undefined {
  const section = config['durable_objects'];
  if (section === undefined) return undefined;
  const object = recordAt(section, 'durable_objects', fail);
  for (const key of Object.keys(object)) {
    if (key !== 'bindings') fail(`durable_objects.${key} is not supported`);
  }
  const storage = storageOfClasses(config['migrations'] ?? [], fail);
  const bindings: Record<string, DurableObjectBinding> = {};
  entriesAt(
    object['bindings'] ?? [],
    'durable_objects.bindings',
    { read: ['name', 'class_name'] },
    fail,
  ).forEach((entry, index) => {
    const where = `durable_objects.bindings[${index}]`;
    const name = stringAt(entry['name'], `${where}.name`, fail);
    const className = stringAt(entry['class_name'], `${where}.class_name`, fail);
    const sqlite = storage.get(className);
    if (sqlite === undefined) {
      fail(
        `${where}.class_name ${className} is in no migration's new_classes or new_sqlite_classes, so its storage is undefined`,
      );
    }
    bindings[name] = { className, useSQLite: sqlite };
  });
  return bindings;
}

function bindingNames(
  value: unknown,
  where: string,
  identity: readonly string[],
  fail: Fail,
): string[] {
  return entriesAt(value, where, { read: ['binding'], identity }, fail).map((entry, index) =>
    stringAt(entry['binding'], `${where}[${index}].binding`, fail),
  );
}

function hyperdrivesOf(value: unknown, fail: Fail): Record<string, string> {
  const hyperdrives: Record<string, string> = {};
  entriesAt(
    value,
    'hyperdrive',
    { read: ['binding', 'localConnectionString'], identity: ['id'] },
    fail,
  ).forEach((entry, index) => {
    const binding = stringAt(entry['binding'], `hyperdrive[${index}].binding`, fail);
    hyperdrives[binding] = stringAt(
      entry['localConnectionString'],
      `hyperdrive[${index}].localConnectionString`,
      fail,
    );
  });
  return hyperdrives;
}

function queuesOf(
  value: unknown,
  fail: Fail,
): Pick<WranglerOptions, 'queueProducers' | 'queueConsumers'> {
  const section = recordAt(value, 'queues', fail);
  for (const key of Object.keys(section)) {
    if (key !== 'producers' && key !== 'consumers') fail(`queues.${key} is not supported`);
  }
  const result: Pick<WranglerOptions, 'queueProducers' | 'queueConsumers'> = {};
  if (section['producers'] !== undefined) {
    const producers: Record<string, QueueProducer> = {};
    entriesAt(
      section['producers'],
      'queues.producers',
      { read: ['binding', 'queue', 'delivery_delay'] },
      fail,
    ).forEach((entry, index) => {
      const where = `queues.producers[${index}]`;
      const queueName = stringAt(entry['queue'], `${where}.queue`, fail);
      const delay = entry['delivery_delay'];
      producers[stringAt(entry['binding'], `${where}.binding`, fail)] =
        delay === undefined
          ? queueName
          : { queueName, deliveryDelay: numberAt(delay, `${where}.delivery_delay`, fail) };
    });
    result.queueProducers = producers;
  }
  if (section['consumers'] !== undefined) {
    const consumers: Record<string, QueueConsumerOptions> = {};
    const numericKeys = [
      ['max_batch_size', 'maxBatchSize'],
      ['max_batch_timeout', 'maxBatchTimeout'],
      ['max_retries', 'maxRetries'],
      ['retry_delay', 'retryDelay'],
    ] as const;
    entriesAt(
      section['consumers'],
      'queues.consumers',
      { read: ['queue', 'dead_letter_queue', ...numericKeys.map(([key]) => key)] },
      fail,
    ).forEach((entry, index) => {
      const where = `queues.consumers[${index}]`;
      const options: QueueConsumerOptions = {};
      for (const [key, option] of numericKeys) {
        if (entry[key] !== undefined) {
          options[option] = numberAt(entry[key], `${where}.${key}`, fail);
        }
      }
      if (entry['dead_letter_queue'] !== undefined) {
        options.deadLetterQueue = stringAt(
          entry['dead_letter_queue'],
          `${where}.dead_letter_queue`,
          fail,
        );
      }
      consumers[stringAt(entry['queue'], `${where}.queue`, fail)] = options;
    });
    result.queueConsumers = consumers;
  }
  return result;
}

function servicesOf(value: unknown, fail: Fail): Record<string, ServiceBinding> {
  const services: Record<string, ServiceBinding> = {};
  entriesAt(value, 'services', { read: ['binding', 'service', 'entrypoint'] }, fail).forEach(
    (entry, index) => {
      const where = `services[${index}]`;
      const name = stringAt(entry['service'], `${where}.service`, fail);
      const entrypoint = entry['entrypoint'];
      services[stringAt(entry['binding'], `${where}.binding`, fail)] =
        entrypoint === undefined
          ? name
          : { name, entrypoint: stringAt(entrypoint, `${where}.entrypoint`, fail) };
    },
  );
  return services;
}

/**
 * Translate a parsed `wrangler` configuration into Miniflare options. A key outside the honored
 * and ignored lists fails and is named, so a deployable configuration cannot quietly diverge from
 * what the test ran.
 */
export function wranglerOptionsOf(
  config: unknown,
  file: string,
  compatibilityDate: string,
): WranglerOptions {
  const fail: Fail = (message) => {
    throw new WranglerError(file, message);
  };
  const root = recordAt(config, 'the configuration', fail);
  for (const key of Object.keys(root)) {
    if (!IGNORED_KEYS.has(key) && !HONORED_KEYS.has(key)) {
      fail(`the key ${key} is not supported by @lostgradient/workerd-testing`);
    }
  }
  if (root['migrations'] !== undefined && root['durable_objects'] === undefined) {
    // Validate the migrations even when no binding uses them.
    storageOfClasses(root['migrations'], fail);
  }
  const options: WranglerOptions = {};
  const flags = compatibilityOf(root, compatibilityDate, fail);
  if (flags !== undefined) options.compatibilityFlags = flags;
  if (root['vars'] !== undefined) options.bindings = varsOf(root['vars'], fail);
  const durableObjects = durableObjectsOf(root, fail);
  if (durableObjects !== undefined) options.durableObjects = durableObjects;
  if (root['d1_databases'] !== undefined) {
    options.d1Databases = bindingNames(
      root['d1_databases'],
      'd1_databases',
      ['database_name', 'database_id', 'preview_database_id', 'migrations_dir'],
      fail,
    );
  }
  if (root['r2_buckets'] !== undefined) {
    options.r2Buckets = bindingNames(
      root['r2_buckets'],
      'r2_buckets',
      ['bucket_name', 'preview_bucket_name', 'jurisdiction'],
      fail,
    );
  }
  if (root['kv_namespaces'] !== undefined) {
    options.kvNamespaces = bindingNames(
      root['kv_namespaces'],
      'kv_namespaces',
      ['id', 'preview_id'],
      fail,
    );
  }
  if (root['hyperdrive'] !== undefined)
    options.hyperdrives = hyperdrivesOf(root['hyperdrive'], fail);
  if (root['queues'] !== undefined) Object.assign(options, queuesOf(root['queues'], fail));
  if (root['services'] !== undefined) options.serviceBindings = servicesOf(root['services'], fail);
  return options;
}

/**
 * Read a `wrangler.jsonc` or `wrangler.json` and translate it into Miniflare options. The file's
 * `compatibility_date` must equal `compatibilityDate`.
 */
export async function readWranglerOptions(
  file: string,
  compatibilityDate: string,
): Promise<WranglerOptions> {
  if (!isAbsolute(file)) throw new Error(`The wrangler path must be absolute: ${file}`);
  if (!/\.jsonc?$/.test(file)) {
    throw new Error(
      `The wrangler file must be a wrangler.jsonc or wrangler.json file: ${file}. TOML is not supported.`,
    );
  }
  let config: unknown;
  try {
    config = Bun.JSONC.parse(await Bun.file(file).text());
  } catch (failure) {
    throw new Error(
      `Unable to read the wrangler file ${file}: ${failure instanceof Error ? failure.message : String(failure)}`,
      { cause: failure },
    );
  }
  return wranglerOptionsOf(config, file, compatibilityDate);
}
