import { afterAll, test } from 'bun:test';
import { SourceMap } from 'node:module';
import { isAbsolute, relative, resolve } from 'node:path';

import type { CaseListing, CaseOutcome } from './in-isolate/runner-durable-object.ts';
import { RUNNER_BINDING_NAME } from './runtime.ts';
import {
  bundleWorker,
  startBundledWorker,
  type RunningWorker,
  type WorkerOptions,
} from './workerd.ts';

type WorkerResponse = Awaited<ReturnType<RunningWorker['dispatchFetch']>>;

/** The Durable Object class the generated entry exports for every case to run inside. */
const RUNNER_CLASS_NAME = 'WorkerdTestingRunner';
const ENTRY_SPECIFIER = 'workerd-testing:runner-entry';
const ENTRY_NAMESPACE = 'workerd-testing';
const NAME_SEPARATOR = ' > ';

const standInPath = new URL('./in-isolate/bun-test-standin.ts', import.meta.url).pathname;
const runnerPath = new URL('./in-isolate/runner-durable-object.ts', import.meta.url).pathname;

export type RunSuiteOptions = Omit<WorkerOptions, 'entry'> & {
  /** Absolute path to the in-isolate test module, which imports from `bun:test`. */
  suite: string;
  /** Module specifiers the bundler resolves to the given absolute path instead. */
  modules?: Readonly<Record<string, string>>;
  /**
   * Durable Object classes the suite's bindings name, as a map from class name to the absolute
   * path of a module that exports a class of that name. The generated entry re-exports each one.
   */
  durableObjectClasses?: Readonly<Record<string, string>>;
};

export type LoadedSuite = {
  /** Every in-isolate case, in registration order, with its full name. */
  cases: readonly { id: number; name: string }[];
  /** Run one case inside the runner Durable Object; rejects with the case's failure. */
  run(id: number): Promise<void>;
  /** Run the `afterAll` hooks that have not run, then dispose workerd. */
  finish(): Promise<void>;
  /** Dispose workerd without running any in-isolate hook. */
  dispose(): Promise<void>;
};

function entrySource(options: RunSuiteOptions): string {
  const classExports = Object.entries(options.durableObjectClasses ?? {}).map(
    ([className, modulePath]) =>
      `export { ${className} } from ${JSON.stringify(modulePath)};`,
  );
  return [
    `import ${JSON.stringify(options.suite)};`,
    `export { ${RUNNER_CLASS_NAME} } from ${JSON.stringify(runnerPath)};`,
    ...classExports,
    'export default {',
    '  fetch(request, env) {',
    `    const runner = env.${RUNNER_BINDING_NAME};`,
    "    return runner.get(runner.idFromName('runner')).fetch(request);",
    '  },',
    '};',
  ].join('\n');
}

function runnerPlugin(options: RunSuiteOptions): Bun.BunPlugin {
  const modules = new Map(Object.entries(options.modules ?? {}));
  return {
    name: 'workerd-testing-runner',
    setup(build) {
      build.onResolve({ filter: /^bun:test$/ }, () => ({ path: standInPath }));
      build.onResolve({ filter: /^workerd-testing:runner-entry$/ }, () => ({
        path: ENTRY_SPECIFIER,
        namespace: ENTRY_NAMESPACE,
      }));
      build.onLoad({ filter: /.*/, namespace: ENTRY_NAMESPACE }, () => ({
        contents: entrySource(options),
        loader: 'js',
      }));
      if (modules.size > 0) {
        build.onResolve({ filter: /.*/ }, ({ path }) => {
          const replacement = modules.get(path);
          return replacement === undefined ? undefined : { path: replacement };
        });
      }
    },
  };
}

function validate(options: RunSuiteOptions): void {
  const workingDirectory = process.cwd();
  if (!isAbsolute(options.suite)) {
    throw new Error(`The suite path must be absolute: ${options.suite}`);
  }
  const fromWorkingDirectory = relative(workingDirectory, options.suite);
  if (fromWorkingDirectory.startsWith('..') || isAbsolute(fromWorkingDirectory)) {
    throw new Error(
      `The suite ${options.suite} lies outside the working directory ${workingDirectory}. ` +
        'Miniflare resolves module paths against process.cwd(), so run bun test from a directory that contains the suite.',
    );
  }
  if (options.durableObjects !== undefined && RUNNER_BINDING_NAME in options.durableObjects) {
    throw new Error(`The Durable Object binding name ${RUNNER_BINDING_NAME} is reserved`);
  }
  for (const [className, modulePath] of Object.entries(options.durableObjectClasses ?? {})) {
    if (!/^[A-Za-z_$][\w$]*$/.test(className) || className === RUNNER_CLASS_NAME) {
      throw new Error(`durableObjectClasses has an unusable class name: ${className}`);
    }
    if (!isAbsolute(modulePath)) {
      throw new Error(`durableObjectClasses.${className} must be an absolute path: ${modulePath}`);
    }
  }
}

function sourceMapOf(script: string): SourceMap | undefined {
  const match = /\/\/# sourceMappingURL=data:application\/json;base64,(\S+)\s*$/.exec(script);
  if (match === null) return undefined;
  try {
    return new SourceMap(JSON.parse(Buffer.from(match[1]!, 'base64').toString('utf8')));
  } catch {
    return undefined;
  }
}

/** Rewrite `at name (module.js:line:column)` frames to the source files the bundle came from. */
function mapFrames(stack: string, map: SourceMap | undefined): string {
  const frames = stack.split('\n').filter((line) => /^\s+at /.test(line));
  if (map === undefined) return frames.join('\n');
  return frames
    .map((frame) =>
      frame.replace(/(\S+?):(\d+):(\d+)(\)?)$/, (whole, _file, line, column, close) => {
        const entry = map.findEntry(Number(line) - 1, Number(column) - 1);
        if (!('originalSource' in entry) || entry.originalSource === undefined) return whole;
        const source = resolve(process.cwd(), entry.originalSource.replace(/^file:\/\//, ''));
        return `${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}${close}`;
      }),
    )
    .join('\n');
}

async function readOutcome(response: WorkerResponse): Promise<CaseOutcome> {
  const text = await response.text();
  if (!response.ok) throw new Error(`The runner answered ${response.status}: ${text}`);
  return JSON.parse(text) as CaseOutcome;
}

async function listCases(
  request: (path: string) => Promise<WorkerResponse>,
  suite: string,
): Promise<CaseListing> {
  try {
    const listed = await request('/__list');
    const text = await listed.text();
    if (!listed.ok) throw new Error(`${listed.status} ${text}`);
    return JSON.parse(text) as CaseListing;
  } catch (failure) {
    throw new Error(
      `Unable to list the cases of ${suite}: ${failure instanceof Error ? failure.message : String(failure)}`,
      { cause: failure },
    );
  }
}

/**
 * Bundle a suite, start it under workerd and list its cases. Disposes workerd and rethrows when
 * any step after the start fails.
 */
export async function loadSuite(options: RunSuiteOptions): Promise<LoadedSuite> {
  validate(options);
  const script = await bundleWorker(ENTRY_SPECIFIER, {
    plugins: [runnerPlugin(options)],
    sourcemap: 'inline',
  }).catch((failure: unknown) => {
    const logs = failure instanceof AggregateError ? (failure.errors as { message: string }[]) : [];
    throw new AggregateError(
      logs,
      `Unable to bundle the suite ${options.suite}: ${
        logs.length === 0 ? String(failure) : logs.map((log) => log.message).join('; ')
      }`,
    );
  });
  const map = sourceMapOf(script);
  const { suite, modules: _modules, durableObjectClasses: _classes, ...workerOptions } = options;
  const worker: RunningWorker = startBundledWorker(
    {
      ...workerOptions,
      durableObjects: {
        ...workerOptions.durableObjects,
        [RUNNER_BINDING_NAME]: { className: RUNNER_CLASS_NAME, useSQLite: true },
      },
    },
    suite,
    script,
  );
  const request = (path: string): Promise<WorkerResponse> =>
    worker.dispatchFetch(`https://workerd-testing.invalid${path}`);
  try {
    const listing = await listCases(request, suite);
    if (listing.length === 0) throw new Error(`The suite ${suite} registered no cases`);
    const names = listing.map(({ id, path }) => ({ id, name: path.join(NAME_SEPARATOR) }));
    const seen = new Set<string>();
    for (const { name } of names) {
      if (seen.has(name)) throw new Error(`The suite ${suite} has two cases named "${name}"`);
      seen.add(name);
    }
    return {
      cases: names,
      async run(id) {
        const outcome = await readOutcome(await request(`/__run?id=${id}`));
        if (outcome.ok) return;
        const error = new Error(outcome.message);
        error.name = outcome.name;
        error.stack = `${outcome.name}: ${outcome.message}\n${mapFrames(outcome.stack, map)}`;
        throw error;
      },
      async finish() {
        try {
          const outcome = await readOutcome(await request('/__finish'));
          if (!outcome.ok) {
            const error = new Error(outcome.message);
            error.name = outcome.name;
            error.stack = `${outcome.name}: ${outcome.message}\n${mapFrames(outcome.stack, map)}`;
            throw error;
          }
        } finally {
          await worker.dispose();
        }
      },
      dispose: () => worker.dispose(),
    };
  } catch (failure) {
    // The original failure is the useful one. A runtime that never started also rejects disposal.
    await worker.dispose().then(
      () => undefined,
      () => undefined,
    );
    throw failure;
  }
}

const callers = new Set<string>();

function callerFile(): string {
  const own = import.meta.path;
  for (const line of new Error().stack?.split('\n').slice(1) ?? []) {
    const match = /\(?((?:file:\/\/)?\/[^():]+?):\d+:\d+\)?$/.exec(line.trim());
    const file = match?.[1]?.replace(/^file:\/\//, '');
    if (file !== undefined && file !== own) return file;
  }
  return '<unknown>';
}

/**
 * Run a suite inside workerd and register one `bun:test` case for each case in it. Call it once,
 * at the top level of a `*.integration.test.ts` file, with top-level `await`.
 */
export async function runSuiteInWorkerd(options: RunSuiteOptions): Promise<void> {
  const caller = callerFile();
  if (callers.has(caller)) {
    throw new Error(
      `runSuiteInWorkerd allows one call per test file, and ${caller} has already made one`,
    );
  }
  callers.add(caller);
  const loaded = await loadSuite(options);
  let inFlight = 0;
  afterAll(async () => {
    // A case that never settled leaves the runner busy: dispose without waiting on it.
    await (inFlight === 0 ? loaded.finish() : loaded.dispose());
  });
  for (const { id, name } of loaded.cases) {
    test(name, async () => {
      inFlight += 1;
      try {
        await loaded.run(id);
      } finally {
        inFlight -= 1;
      }
    });
  }
}
