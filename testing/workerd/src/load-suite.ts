import { SourceMap } from 'node:module';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  lcovOf,
  lineHitsOf,
  mergeLineHits,
  readBestEffortCoverage,
  writeCoverageFile,
  type LineHits,
} from './coverage.ts';
import type { CaseListing, CaseOutcome } from './in-isolate/runner-durable-object.ts';
import { CALLBACK_HEADER, RUNNER_BINDING_NAME } from './runtime.ts';
import {
  MAIN_WORKER_NAME,
  bundleAuxiliaryWorkers,
  bundleWorker,
  resolveWranglerOptions,
  startBundledWorker,
  type RunningWorker,
  type WorkerOptions,
  type WorkflowBindings,
} from './workerd.ts';

type WorkerResponse = Awaited<ReturnType<RunningWorker['dispatchFetch']>>;

/** The Durable Object class the generated entry exports for every case to run inside. */
const RUNNER_CLASS_NAME = 'WorkerdTestingRunner';
const ENTRY_SPECIFIER = 'workerd-testing:runner-entry';
const ENTRY_NAMESPACE = 'workerd-testing';
const NAME_SEPARATOR = ' > ';
/** The path on which the generated entry reports which handlers the suite defines. */
const HANDLERS_PATH = '/__handlers';

const standInPath = fileURLToPath(new URL('./in-isolate/bun-test-standin.ts', import.meta.url));
const runnerPath = fileURLToPath(new URL('./in-isolate/runner-durable-object.ts', import.meta.url));
const runtimePath = fileURLToPath(new URL('./runtime.ts', import.meta.url));

/**
 * What `runSuiteInWorkerd` takes: a Worker's options, but never `exactCompatibilityFlags`, since the
 * runner's own entry always needs `nodejs_compat`.
 */
export type RunSuiteOptions = Omit<WorkerOptions, 'entry' | 'exactCompatibilityFlags'> & {
  /** Absolute path to the in-isolate test module, which imports from `bun:test`. */
  suite: string;
  /** Module specifiers the bundler resolves to the given absolute path instead. */
  modules?: Readonly<Record<string, string>>;
  /**
   * Durable Object classes the suite's bindings name, as a map from class name to the absolute
   * path of a module that exports a class of that name. The generated entry re-exports each one.
   */
  durableObjectClasses?: Readonly<Record<string, string>>;
  /**
   * Workflow bindings, keyed by binding name, as `{ name, className }`. The suite module must
   * export each class, which can be a re-export of the class under test. The generated entry
   * exports an instrumented subclass of it, so `introspectWorkflow` and
   * `introspectWorkflowInstance` in `./runtime` can reach its instances.
   */
  workflows?: WorkflowBindings;
};

/** Where `loadSuite` writes the suite's coverage: a directory, and the host test file it is for. */
export type CoverageTarget = { directory: string; hostFile: string };

/** The runner's own modules, which a coverage report leaves out. */
const RUNNER_MODULES = [dirname(standInPath), runtimePath];

/** One Worker of the suite, the main one or an auxiliary one, with its bundle and its source map. */
type CoveredWorker = { name: string; script: string; map: SourceMap | undefined };

async function writeCoverage(
  target: CoverageTarget,
  worker: RunningWorker,
  covered: readonly CoveredWorker[],
): Promise<void> {
  if (worker.getInspectorUrl === undefined) return;
  const inspectorUrl = await worker.getInspectorUrl();
  const hits: LineHits = new Map();
  for (const { name, script, map } of covered) {
    if (map === undefined) continue;
    const scripts = await readBestEffortCoverage(inspectorUrl, name);
    mergeLineHits(hits, lineHitsOf(script, map.payload, scripts));
  }
  const workingDirectory = process.cwd();
  await writeCoverageFile(
    target.directory,
    target.hostFile,
    workingDirectory,
    lcovOf(hits, workingDirectory, RUNNER_MODULES),
  );
}

/** The options once any `wrangler` file has been applied. */
type ResolvedSuiteOptions = Omit<RunSuiteOptions, 'wrangler'>;

type LoadedSuite = {
  /** Every in-isolate case, in registration order, with its full name. */
  cases: readonly { id: number; name: string }[];
  /** Run one case inside the runner Durable Object; rejects with the case's failure. */
  run(id: number): Promise<void>;
  /** Run the `afterAll` hooks that have not run, then dispose workerd. */
  finish(): Promise<void>;
  /** Dispose workerd without running any in-isolate hook. */
  dispose(): Promise<void>;
};

/** The name the generated entry exports `binding`'s own Workflow subclass under. */
function workflowExportName(options: ResolvedSuiteOptions, binding: string): string {
  return `__WorkflowBinding${Object.keys(options.workflows ?? {}).indexOf(binding)}`;
}

function entrySource(options: ResolvedSuiteOptions): string {
  // Each class is exported under its own name as a generated subclass that lets the helpers in
  // `./runtime` reach into its objects. The original's source is untouched.
  const classes = Object.entries(options.durableObjectClasses ?? {});
  const classExports = classes.flatMap(([className, modulePath]) => [
    `import { ${className} as __original_${className} } from ${JSON.stringify(modulePath)};`,
    `export const ${className} = __instrument(__original_${className});`,
  ]);
  // Each Workflow binding gets the suite's class exported again as its own subclass, so an
  // instance's class says which binding started it, even when two bindings run one class.
  const workflowBindings = Object.entries(options.workflows ?? {});
  const workflowExports =
    workflowBindings.length === 0
      ? []
      : [
          "import { env as __env } from 'cloudflare:workers';",
          `import { instrumentWorkflowClass as __instrumentWorkflow, registerWorkflowBindings as __registerWorkflows } from ${JSON.stringify(runtimePath)};`,
          `__registerWorkflows(__env, ${JSON.stringify(
            workflowBindings.map(([binding, { className }]) => [binding, className]),
          )});`,
          ...workflowBindings.map(
            ([binding, { className }]) =>
              `export const ${workflowExportName(options, binding)} = __instrumentWorkflow(__suite[${JSON.stringify(className)}], ${JSON.stringify(className)}, ${JSON.stringify(binding)});`,
          ),
        ];
  return [
    // A bare import is dropped when the suite's package declares "sideEffects": false, which
    // registers no cases. Using the namespace keeps the module and its evaluation.
    `import * as __suite from ${JSON.stringify(options.suite)};`,
    'globalThis.__workerdTestingSuite = __suite;',
    `import { instrumentDurableObjectClass as __instrument } from ${JSON.stringify(runtimePath)};`,
    `export { ${RUNNER_CLASS_NAME} } from ${JSON.stringify(runnerPath)};`,
    ...classExports,
    ...workflowExports,
    // The suite's `queue` handler is a named export, or a member of its default export, as a
    // Worker module defines it. The Worker's `queue` event goes to it the way `fetch` goes to the
    // runner, and `${HANDLERS_PATH}` tells the host whether there is one.
    'function __suiteQueueHandler() {',
    '  const suite = globalThis.__workerdTestingSuite;',
    "  if (typeof suite.queue === 'function') return suite.queue.bind(suite);",
    '  const worker = suite.default;',
    "  if (worker && typeof worker.queue === 'function') return worker.queue.bind(worker);",
    '  return undefined;',
    '}',
    'export default {',
    '  fetch(request, env) {',
    `    if (new URL(request.url).pathname === ${JSON.stringify(HANDLERS_PATH)}) {`,
    '      return Response.json({ queue: __suiteQueueHandler() !== undefined });',
    '    }',
    `    const runner = env.${RUNNER_BINDING_NAME};`,
    "    return runner.get(runner.idFromName('runner')).fetch(request);",
    '  },',
    '  queue(batch, env, context) {',
    '    const handler = __suiteQueueHandler();',
    "    if (handler === undefined) throw new Error('The suite has no queue handler');",
    '    return handler(batch, env, context);',
    '  },',
    '};',
  ].join('\n');
}

/** Resolve each specifier in `modules` to its replacement, for the suite and the auxiliary Workers. */
function replaceModules(
  build: Bun.PluginBuilder,
  modules: Readonly<Record<string, string>> | undefined,
): void {
  const replacements = new Map(Object.entries(modules ?? {}));
  if (replacements.size === 0) return;
  build.onResolve({ filter: /.*/ }, ({ path }) => {
    const replacement = replacements.get(path);
    return replacement === undefined ? undefined : { path: replacement };
  });
}

function modulesPlugin(modules: Readonly<Record<string, string>> | undefined): Bun.BunPlugin {
  return {
    name: 'workerd-testing-modules',
    setup(build) {
      replaceModules(build, modules);
    },
  };
}

function runnerPlugin(options: ResolvedSuiteOptions): Bun.BunPlugin {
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
      replaceModules(build, options.modules);
    },
  };
}

function validate(options: ResolvedSuiteOptions): void {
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
  const callerBindingNames = [
    ...Object.keys(options.durableObjects ?? {}),
    ...(options.d1Databases ?? []),
    ...(options.r2Buckets ?? []),
    ...Object.keys(options.hyperdrives ?? {}),
    ...Object.keys(options.bindings ?? {}),
    ...(options.kvNamespaces ?? []),
    ...Object.keys(options.queueProducers ?? {}),
    ...Object.keys(options.serviceBindings ?? {}),
    ...Object.keys(options.workflows ?? {}),
  ];
  for (const reserved of [RUNNER_BINDING_NAME, CALLBACK_HEADER]) {
    if (callerBindingNames.includes(reserved)) {
      throw new Error(`The binding name ${reserved} is reserved by @lostgradient/workerd-testing`);
    }
  }
  for (const [name, worker] of Object.entries(options.auxiliaryWorkers ?? {})) {
    if (name === MAIN_WORKER_NAME) {
      throw new Error(`auxiliaryWorkers.${name} is the name of the main Worker`);
    }
    if (!isAbsolute(worker.entry)) {
      throw new Error(`auxiliaryWorkers.${name}.entry must be an absolute path: ${worker.entry}`);
    }
  }
  for (const [binding, { name, className }] of Object.entries(options.workflows ?? {})) {
    if (
      !/^[A-Za-z_$][\w$]*$/.test(className) ||
      className === RUNNER_CLASS_NAME ||
      Object.hasOwn(options.durableObjectClasses ?? {}, className)
    ) {
      throw new Error(`workflows.${binding} has an unusable class name: ${className}`);
    }
    if (name === '') throw new Error(`workflows.${binding}.name must not be empty`);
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

async function suiteDefinesQueueHandler(
  request: (path: string) => Promise<WorkerResponse>,
): Promise<boolean> {
  const response = await request(HANDLERS_PATH);
  const text = await response.text();
  if (!response.ok) throw new Error(`The runner answered ${response.status}: ${text}`);
  return (JSON.parse(text) as { queue: boolean }).queue;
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
export async function loadSuite(
  given: RunSuiteOptions,
  coverage?: CoverageTarget,
): Promise<LoadedSuite> {
  const options = await resolveWranglerOptions(given);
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
  const auxiliaryScripts = await bundleAuxiliaryWorkers(options.auxiliaryWorkers, {
    plugins: [modulesPlugin(options.modules)],
    // Only a coverage run reads the source maps of the auxiliary Workers.
    ...(coverage === undefined ? {} : { sourcemap: 'inline' as const }),
  });
  const map = sourceMapOf(script);
  const coveredWorkers: CoveredWorker[] = [
    { name: MAIN_WORKER_NAME, script, map },
    ...Object.entries(auxiliaryScripts).map(([name, bundle]) => ({
      name,
      script: bundle,
      map: sourceMapOf(bundle),
    })),
  ];
  const { suite, modules: _modules, durableObjectClasses: _classes, ...workerOptions } = options;
  const worker: RunningWorker = startBundledWorker(
    {
      ...workerOptions,
      ...(coverage === undefined ? {} : { inspector: true }),
      ...(options.workflows === undefined
        ? {}
        : {
            workflows: Object.fromEntries(
              Object.entries(options.workflows).map(([binding, { name }]) => [
                binding,
                { name, className: workflowExportName(options, binding) },
              ]),
            ),
          }),
      durableObjects: {
        ...workerOptions.durableObjects,
        [RUNNER_BINDING_NAME]: { className: RUNNER_CLASS_NAME, useSQLite: true },
      },
    },
    suite,
    script,
    auxiliaryScripts,
  );
  const request = (path: string): Promise<WorkerResponse> =>
    worker.dispatchFetch(`https://workerd-testing.invalid${path}`);
  try {
    const consumed = Object.keys(options.queueConsumers ?? {}).length > 0;
    if (consumed && !(await suiteDefinesQueueHandler(request))) {
      throw new Error(
        `queueConsumers is set, but the suite ${suite} defines no queue handler. Export a queue function from the suite, or a default export with a queue method, for the generated entry to deliver batches to.`,
      );
    }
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
          try {
            // Only here: the isolate is idle, so the inspector answers.
            if (coverage !== undefined) await writeCoverage(coverage, worker, coveredWorkers);
          } finally {
            await worker.dispose();
          }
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
