import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { builtinModules } from 'node:module';

import { readWranglerOptions } from './wrangler.ts';

/** The shared compatibility date for every Corvidae workerd integration suite. */
export const WORKERD_COMPATIBILITY_DATE = '2026-08-06';

/** The name of the Worker that runs the suite or entry; an auxiliary Worker may not take it. */
export const MAIN_WORKER_NAME = 'test-worker';

export type OutboundService = (request: Request) => Response | Promise<Response>;

export type DurableObjectBinding = { className: string; useSQLite?: boolean };

/** How a queue consumer batches and retries. Each field is Miniflare's own option of that name. */
export type QueueConsumerOptions = {
  maxBatchSize?: number;
  maxBatchTimeout?: number;
  maxRetries?: number;
  deadLetterQueue?: string;
  retryDelay?: number;
};

/** A queue producer: the queue's name, or the name with a delivery delay in seconds. */
export type QueueProducer = string | { queueName: string; deliveryDelay?: number };

/** A service binding: the name of a Worker, or the name with one of its named entrypoints. */
export type ServiceBinding = string | { name: string; entrypoint?: string };

/**
 * A Worker that runs beside the main one, bundled the same way. The main Worker reaches it through
 * a service binding that names it (`serviceBindings`).
 */
export type AuxiliaryWorker = {
  /** Absolute path to the Worker's entry. Like the main entry, it must lie inside the working directory. */
  entry: string;
  /** Plain-text variables for the auxiliary Worker's `env`. */
  bindings?: Readonly<Record<string, string>>;
};

export type WorkerOptions = {
  entry: string;
  assets?: string;
  /**
   * Durable Object bindings, keyed by binding name. A string is the class name. Use
   * `{ className, useSQLite: true }` for a SQLite-backed class, which `ctx.storage.sql` requires.
   */
  durableObjects?: Record<string, string | DurableObjectBinding>;
  d1Databases?: readonly string[];
  r2Buckets?: readonly string[];
  hyperdrives?: Record<string, string>;
  outboundService?: OutboundService;
  /**
   * Plain-text variables for the Worker's `env`, the equivalent of `vars` in a
   * `wrangler.jsonc`. Values are strings only; secrets and JSON values are not supported.
   */
  bindings?: Readonly<Record<string, string>>;
  /**
   * The compatibility date the Worker runs on. Defaults to {@link WORKERD_COMPATIBILITY_DATE}. Set
   * it to the date a deployment declares, so the test runs the Worker the way it deploys. A
   * `wrangler` file's `compatibility_date` must equal it.
   */
  compatibilityDate?: string;
  /**
   * Extra compatibility flags. `nodejs_compat` is always on unless `exactCompatibilityFlags` is
   * set.
   */
  compatibilityFlags?: readonly string[];
  /**
   * Run with exactly the `compatibilityFlags` given, without the `nodejs_compat` default. For a
   * test of a Worker whose deployment declares its own flags, so a flag the code needs and the
   * deployment lacks fails the test.
   */
  exactCompatibilityFlags?: boolean;
  /** KV namespace bindings, by binding name. */
  kvNamespaces?: readonly string[];
  /** Queue producer bindings, keyed by binding name. */
  queueProducers?: Readonly<Record<string, QueueProducer>>;
  /**
   * Queues this Worker's `queue` handler consumes: a list of queue names, or a map from a queue
   * name to its batching and retry options.
   */
  queueConsumers?: readonly string[] | Readonly<Record<string, QueueConsumerOptions>>;
  /** Service bindings, keyed by binding name. A name that is a key of `auxiliaryWorkers` reaches it. */
  serviceBindings?: Readonly<Record<string, ServiceBinding>>;
  /** Auxiliary Workers, keyed by the Worker name that `serviceBindings` uses. */
  auxiliaryWorkers?: Readonly<Record<string, AuxiliaryWorker>>;
  /**
   * Absolute path to a `wrangler.jsonc` or `wrangler.json` that supplies bindings. An option passed
   * directly replaces the file's value for that option.
   */
  wrangler?: string;
};

/** Workflow bindings, keyed by binding name. The Worker's entry must export each class. */
export type WorkflowBindings = Readonly<Record<string, { name: string; className: string }>>;

/** What `startBundledWorker` accepts: the options with any `wrangler` file already applied. */
export type ResolvedWorkerOptions = Omit<WorkerOptions, 'entry' | 'wrangler'> & {
  workflows?: WorkflowBindings;
  /** Open workerd's inspector on a free port, which `getInspectorUrl` then reports. */
  inspector?: boolean;
};

/** One thing the Worker wrote to its console: `console.warn` gives the level `warn`, and so on. */
export type WorkerLogEntry = { level: string; message: string };

export type WorkerBindings = {
  /** What the Worker has logged so far, in arrival order, as a new array on each call. */
  logs(): readonly WorkerLogEntry[];
  /** Empty what `logs()` returns. Later output is captured as before. */
  clearLogs(): void;
  dispatchFetch: Miniflare['dispatchFetch'];
  getD1Database(binding: string): ReturnType<Miniflare['getD1Database']>;
  getR2Bucket(binding: string): ReturnType<Miniflare['getR2Bucket']>;
  getKVNamespace(binding: string): ReturnType<Miniflare['getKVNamespace']>;
  getDurableObjectNamespace(binding: string): ReturnType<Miniflare['getDurableObjectNamespace']>;
  /**
   * Evict one object of a `durableObjects` binding from the host: instance memory is lost and
   * storage survives. Hibernatable WebSockets stay open unless `webSockets` is `'close'`. This is
   * not the in-isolate `evictDurableObject` of `/runtime`, which aborts the object and so closes
   * them. It waits for the object to become idle and rejects after a timeout if it does not, and
   * rejects at once for an object that is not running, one workerd hibernated on its own included.
   * It rejects with a `TypeError` for an unknown binding, or an object with no string `id` or
   * `name`; an `undefined` `id` counts as absent.
   */
  evictDurableObject(
    binding: string,
    object: { name: string } | { id: string },
    options?: { webSockets?: 'hibernate' | 'close' },
  ): Promise<void>;
  outboundService: OutboundService | undefined;
};

/** A running local workerd instance and the bindings its Worker receives. */
export type RunningWorker = WorkerBindings & {
  dispose(): Promise<void>;
  /** The inspector's URL; undefined unless the worker started with `inspector: true`. */
  getInspectorUrl: (() => Promise<URL>) | undefined;
};

/** What `bundleWorker` adds beyond bundling one entry file. */
export type BundleOptions = {
  plugins?: Bun.BunPlugin[];
  sourcemap?: 'inline';
  /**
   * Whether the Worker runs with `nodejs_compat`, which the `require` banner needs to import
   * `node:module`. Defaults to true; a Worker that runs without the flag gets no banner.
   */
  nodeCompatibility?: boolean;
};

/** The banner that gives a bundle a `require`; it imports `node:module`, so it needs `nodejs_compat`. */
const REQUIRE_BANNER =
  'import { createRequire as __workerdCreateRequire } from "node:module"; const require = __workerdCreateRequire("/worker.js");';

/** Bundle an entry for workerd and return the script. */
export async function bundleWorker(
  entry: string,
  { plugins, sourcemap, nodeCompatibility = true }: BundleOptions = {},
): Promise<string> {
  const build = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    format: 'esm',
    // workerd resolves cloudflare:* modules (cloudflare:workers and so on) at runtime.
    external: ['node:*', 'cloudflare:*', ...builtinModules],
    // Bun emits dynamic CommonJS requires for pg. workerd's nodejs_compat loader
    // supplies those builtins through createRequire; a fixed filename is necessary
    // because this runtime does not populate import.meta.url for bundled modules.
    ...(nodeCompatibility ? { banner: REQUIRE_BANNER } : {}),
    ...(plugins === undefined ? {} : { plugins }),
    ...(sourcemap === undefined ? {} : { sourcemap }),
  });
  if (!build.success) {
    throw new AggregateError(
      build.logs,
      `Unable to bundle Worker entry ${entry}: ${build.logs.map((log) => log.message).join('; ')}`,
    );
  }
  return build.outputs[0]!.text();
}

/** Bundle each auxiliary Worker's entry. The result is keyed by Worker name. */
export async function bundleAuxiliaryWorkers(
  auxiliaryWorkers: Readonly<Record<string, AuxiliaryWorker>> | undefined,
  bundleOptions: BundleOptions = {},
): Promise<Record<string, string>> {
  // No prototype: a Worker named `__proto__` or `constructor` is an ordinary key.
  const scripts = Object.create(null) as Record<string, string>;
  for (const [name, worker] of Object.entries(auxiliaryWorkers ?? {})) {
    scripts[name] = await bundleWorker(worker.entry, bundleOptions);
  }
  return scripts;
}

/**
 * Apply the `wrangler` file, if there is one, to the options. Every option passed directly wins
 * over the file's value for that option.
 */
export async function resolveWranglerOptions<Options extends { wrangler?: string }>(
  options: Options,
): Promise<Omit<Options, 'wrangler'>> {
  const { wrangler, ...explicit } = options;
  if (wrangler === undefined) return explicit;
  const { compatibilityDate } = explicit as { compatibilityDate?: string };
  const fromFile = await readWranglerOptions(
    wrangler,
    compatibilityDate ?? WORKERD_COMPATIBILITY_DATE,
  );
  const defined = Object.fromEntries(
    Object.entries(explicit).filter(([, value]) => value !== undefined),
  );
  return { ...fromFile, ...defined } as Omit<Options, 'wrangler'>;
}

function producersOf(
  producers: Readonly<Record<string, QueueProducer>>,
): Record<string, { queueName: string; deliveryDelay?: number }> {
  return Object.fromEntries(
    Object.entries(producers).map(([binding, producer]) => [
      binding,
      typeof producer === 'string' ? { queueName: producer } : producer,
    ]),
  );
}

function consumersOf(
  consumers: NonNullable<ResolvedWorkerOptions['queueConsumers']>,
): Record<string, QueueConsumerOptions> {
  if (!Array.isArray(consumers)) return { ...(consumers as Record<string, QueueConsumerOptions>) };
  return Object.fromEntries((consumers as readonly string[]).map((queue) => [queue, {}]));
}

type WorkerScript = { moduleName: string; script: string };

/** The flags a Worker runs with: `nodejs_compat` and the given ones, or only the given ones when exact. */
function compatibilityFlagsOf(options: ResolvedWorkerOptions): string[] {
  const flags = options.compatibilityFlags ?? [];
  return [
    ...new Set(options.exactCompatibilityFlags === true ? flags : ['nodejs_compat', ...flags]),
  ];
}

/** The Miniflare options every Worker takes from `options`, apart from its code and name. */
function sharedWorkerOptions(options: ResolvedWorkerOptions) {
  return {
    compatibilityDate: options.compatibilityDate ?? WORKERD_COMPATIBILITY_DATE,
    compatibilityFlags: compatibilityFlagsOf(options),
    ...(options.outboundService === undefined ? {} : { outboundService: options.outboundService }),
  };
}

function mainWorkerOptions(options: ResolvedWorkerOptions, main: WorkerScript) {
  return {
    name: MAIN_WORKER_NAME,
    modules: [{ type: 'ESModule' as const, path: main.moduleName, contents: main.script }],
    ...sharedWorkerOptions(options),
    ...(options.assets === undefined
      ? {}
      : {
          assets: {
            directory: options.assets,
            binding: 'ASSETS',
            routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
          },
        }),
    ...(options.durableObjects === undefined ? {} : { durableObjects: options.durableObjects }),
    ...(options.d1Databases === undefined ? {} : { d1Databases: [...options.d1Databases] }),
    ...(options.r2Buckets === undefined ? {} : { r2Buckets: [...options.r2Buckets] }),
    ...(options.kvNamespaces === undefined ? {} : { kvNamespaces: [...options.kvNamespaces] }),
    ...(options.hyperdrives === undefined ? {} : { hyperdrives: options.hyperdrives }),
    ...(options.queueProducers === undefined
      ? {}
      : { queueProducers: producersOf(options.queueProducers) }),
    ...(options.queueConsumers === undefined
      ? {}
      : { queueConsumers: consumersOf(options.queueConsumers) }),
    ...(options.serviceBindings === undefined
      ? {}
      : { serviceBindings: { ...options.serviceBindings } }),
    ...(options.workflows === undefined
      ? {}
      : {
          workflows: Object.fromEntries(
            Object.entries(options.workflows).map(([binding, { name, className }]) => [
              binding,
              { name, className },
            ]),
          ),
        }),
    ...(options.bindings === undefined ? {} : { bindings: { ...options.bindings } }),
  };
}

function auxiliaryWorkerOptions(
  options: ResolvedWorkerOptions,
  name: string,
  worker: AuxiliaryWorker,
  script: string,
) {
  return {
    name,
    modules: [{ type: 'ESModule' as const, path: worker.entry, contents: script }],
    ...sharedWorkerOptions(options),
    ...(worker.bindings === undefined ? {} : { bindings: { ...worker.bindings } }),
  };
}

/**
 * Miniflare 5 reaches the runtime through an undici dispatcher that rewrites the request's origin.
 * Bun answers `import 'undici'` with its own fetch, which ignores a dispatcher, so a request to
 * the host the caller named would go to that host. This rewrites the URL to the runtime's own
 * address first, as Miniflare 4 did, and Miniflare sends it from there.
 */
function dispatchFetchToRuntime(miniflare: Miniflare): Miniflare['dispatchFetch'] {
  return async (input, init, options) => {
    const runtime = await miniflare.ready;
    const forward = new Request(input as never, init as never);
    const url = new URL(forward.url);
    url.protocol = runtime.protocol;
    url.host = runtime.host;
    return miniflare.dispatchFetch(new Request(url.href, forward) as never, undefined, options);
  };
}

/**
 * Start an already bundled script under workerd through Miniflare. `auxiliaryScripts` holds each
 * auxiliary Worker's bundle, keyed by name. The caller owns disposal.
 */
export function startBundledWorker(
  options: ResolvedWorkerOptions,
  moduleName: string,
  script: string,
  auxiliaryScripts: Readonly<Record<string, string>> = {},
): RunningWorker {
  const main = mainWorkerOptions(options, { moduleName, script });
  const auxiliaries = Object.entries(options.auxiliaryWorkers ?? {}).map(([name, worker]) => {
    const bundle = Object.hasOwn(auxiliaryScripts, name) ? auxiliaryScripts[name] : undefined;
    if (bundle === undefined) throw new Error(`The auxiliary Worker ${name} has no bundle`);
    return auxiliaryWorkerOptions(options, name, worker, bundle);
  });
  const entries: WorkerLogEntry[] = [];
  // Class names, not the caller's objects: eviction names the classes the Worker started with,
  // whatever the caller does to its options later.
  const classNames = new Map(
    Object.entries(options.durableObjects ?? {}).map(([binding, declared]) => [
      binding,
      typeof declared === 'string' ? declared : declared.className,
    ]),
  );
  // With auxiliary Workers Miniflare needs the Workers array, and its first Worker is the one
  // that `dispatchFetch` and the binding accessors address.
  // Port 0 lets workerd take a free port, so parallel test files never collide.
  const inspectorOption = options.inspector === true ? { inspectorPort: 0 } : {};
  // Miniflare 5 takes its own options shape, with every Worker under `workers`. The options this
  // module builds are Miniflare's v4 shape, so `convertV4MiniflareOptions` (Miniflare's own
  // migration path) maps them. It also keeps the dev registry off, so parallel test files never
  // see each other's Workers.
  const miniflare = new Miniflare(
    convertV4MiniflareOptions({
      ...(auxiliaries.length === 0 ? main : { workers: [main, ...auxiliaries] }),
      ...inspectorOption,
      // With a handler Miniflare writes nothing itself, so this echoes each entry. It must return
      // nothing, or Miniflare refuses it.
      handleStructuredLogs: ({ level, message }: WorkerLogEntry): void => {
        entries.push({ level, message });
        // eslint-disable-next-line no-console -- the echo that keeps the Worker's output visible.
        const print = level === 'warn' || level === 'error' ? console.error : console.log;
        print(message);
      },
    }),
  );
  return {
    logs: () => [...entries],
    clearLogs: () => {
      entries.length = 0;
    },
    dispatchFetch: dispatchFetchToRuntime(miniflare),
    getD1Database: miniflare.getD1Database.bind(miniflare),
    getR2Bucket: miniflare.getR2Bucket.bind(miniflare),
    getKVNamespace: miniflare.getKVNamespace.bind(miniflare),
    getDurableObjectNamespace: miniflare.getDurableObjectNamespace.bind(miniflare),
    evictDurableObject: async (binding, object, { webSockets } = {}) => {
      const className = classNames.get(binding);
      if (className === undefined) {
        throw new TypeError(`No Durable Object binding named ${JSON.stringify(binding)}`);
      }
      // Miniflare reads its argument after an await, so it gets a copy made now. The value decides,
      // not the key: `{ name, id: undefined }` typechecks, and Miniflare turns an undefined id
      // and name into `idFromName(undefined)`, the object named "undefined".
      const { id, name } = object as { id?: unknown; name?: unknown };
      const value = id === undefined ? name : id;
      if (typeof value !== 'string') {
        throw new TypeError('A Durable Object needs a string id or name');
      }
      const target = {
        ...(id === undefined ? { name: value } : { id: value }),
        ...(webSockets === undefined ? {} : { webSockets }),
      };
      await miniflare.unsafeEvictDurableObject(MAIN_WORKER_NAME, className, target);
    },
    outboundService: options.outboundService,
    dispose: async () => {
      await miniflare.dispose();
      entries.length = 0;
    },
    getInspectorUrl: options.inspector === true ? () => miniflare.getInspectorURL() : undefined,
  };
}

/** Bundle an entry point and start it under workerd through Miniflare. The caller owns disposal. */
export async function startWorker(options: WorkerOptions): Promise<RunningWorker> {
  const { entry, ...rest } = options;
  const resolved = await resolveWranglerOptions(rest);
  const bundleOptions = {
    nodeCompatibility: compatibilityFlagsOf(resolved).includes('nodejs_compat'),
  };
  const script = await bundleWorker(entry, bundleOptions);
  const auxiliaryScripts = await bundleAuxiliaryWorkers(resolved.auxiliaryWorkers, bundleOptions);
  return startBundledWorker(resolved, entry, script, auxiliaryScripts);
}

/**
 * Bundle an entry point, run it under workerd, then dispose it after the callback settles.
 */
export async function withWorker<T>(
  options: WorkerOptions,
  callback: (bindings: WorkerBindings) => Promise<T>,
): Promise<T> {
  const worker = await startWorker(options);
  try {
    return await callback(worker);
  } finally {
    await worker.dispose();
  }
}
