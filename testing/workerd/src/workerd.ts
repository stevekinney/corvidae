import { Miniflare } from 'miniflare';
import { builtinModules } from 'node:module';

/** The shared compatibility date for every Corvidae workerd integration suite. */
export const WORKERD_COMPATIBILITY_DATE = '2026-08-06';

export type OutboundService = (request: Request) => Response | Promise<Response>;

export type DurableObjectBinding = { className: string; useSQLite?: boolean };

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
};

export type WorkerBindings = {
  dispatchFetch: Miniflare['dispatchFetch'];
  getD1Database(binding: string): ReturnType<Miniflare['getD1Database']>;
  getR2Bucket(binding: string): ReturnType<Miniflare['getR2Bucket']>;
  getDurableObjectNamespace(binding: string): ReturnType<Miniflare['getDurableObjectNamespace']>;
  outboundService: OutboundService | undefined;
};

/** A running local workerd instance and the bindings its Worker receives. */
export type RunningWorker = WorkerBindings & {
  dispose(): Promise<void>;
};

/** What `bundleWorker` adds beyond bundling one entry file. */
export type BundleOptions = {
  plugins?: Bun.BunPlugin[];
  sourcemap?: 'inline';
};

/** Bundle an entry for workerd and return the script. */
export async function bundleWorker(
  entry: string,
  { plugins, sourcemap }: BundleOptions = {},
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
    banner:
      'import { createRequire as __workerdCreateRequire } from "node:module"; const require = __workerdCreateRequire("/worker.js");',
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

/** Start an already bundled script under workerd through Miniflare. The caller owns disposal. */
export function startBundledWorker(
  options: Omit<WorkerOptions, 'entry'>,
  moduleName: string,
  script: string,
): RunningWorker {
  const miniflare = new Miniflare({
    name: 'test-worker',
    modules: [{ type: 'ESModule', path: moduleName, contents: script }],
    compatibilityDate: WORKERD_COMPATIBILITY_DATE,
    compatibilityFlags: ['nodejs_compat'],
    ...(options.assets === undefined
      ? {}
      : {
          assets: {
            directory: options.assets,
            binding: 'ASSETS',
            workerName: 'test-worker',
            routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
          },
        }),
    ...(options.durableObjects === undefined ? {} : { durableObjects: options.durableObjects }),
    ...(options.d1Databases === undefined ? {} : { d1Databases: [...options.d1Databases] }),
    ...(options.r2Buckets === undefined ? {} : { r2Buckets: [...options.r2Buckets] }),
    ...(options.hyperdrives === undefined ? {} : { hyperdrives: options.hyperdrives }),
    ...(options.outboundService === undefined ? {} : { outboundService: options.outboundService }),
    ...(options.bindings === undefined ? {} : { bindings: { ...options.bindings } }),
  });
  return {
    dispatchFetch: miniflare.dispatchFetch.bind(miniflare),
    getD1Database: miniflare.getD1Database.bind(miniflare),
    getR2Bucket: miniflare.getR2Bucket.bind(miniflare),
    getDurableObjectNamespace: miniflare.getDurableObjectNamespace.bind(miniflare),
    outboundService: options.outboundService,
    dispose: () => miniflare.dispose(),
  };
}

/** Bundle an entry point and start it under workerd through Miniflare. The caller owns disposal. */
export async function startWorker(options: WorkerOptions): Promise<RunningWorker> {
  const script = await bundleWorker(options.entry);
  return startBundledWorker(options, options.entry, script);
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
