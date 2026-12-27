import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { environmentConfiguration } from '../environment-configuration.ts';
import { spawnWithHangGuard } from '../hang-guard.ts';

const compileProgram = `
import { sveltePlugin } from '@lostgradient/testing';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
const { sourcePaths, root, conditions, compilerRoot } = await Bun.stdin.json();
if (typeof document !== 'undefined' || typeof window !== 'undefined') {
  throw new Error('Server rendering must start without DOM globals');
}
const sveltePackageDirectories = new Map();
function requiresSvelteCompilation(resolved) {
  if (/\\.svelte(?:\\.[jt]s)?$/.test(resolved)) return true;
  let directory = dirname(resolved);
  if (sveltePackageDirectories.has(directory)) return sveltePackageDirectories.get(directory);
  const initialDirectory = directory;
  while (directory !== dirname(directory)) {
    const manifestPath = join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const compile = manifest.name !== 'svelte' && Boolean(manifest.svelte || manifest.peerDependencies?.svelte);
      sveltePackageDirectories.set(initialDirectory, compile);
      return compile;
    }
    directory = dirname(directory);
  }
  return false;
}
const result = await Bun.build({
  entrypoints: sourcePaths,
  root,
  naming: {
    entry: '[dir]/[name].[ext]',
    asset: 'assets/[name]-[hash].[ext]',
    chunk: 'chunks/[name]-[hash].[ext]',
  },
  target: 'bun',
  conditions,
  plugins: [sveltePlugin({ generate: 'server', rootDir: compilerRoot }), {
    name: 'preserve-source-dependency-ownership',
    setup(builder) {
      builder.onResolve({ filter: /^[^./]/ }, ({ path, importer, resolveDir }) => {
        if (path.startsWith('@lostgradient/')) return undefined;
        if (path === 'esm-env' || path.startsWith('esm-env/')) return undefined;
        if (/^(node|bun):/.test(path)) return { path, external: true };
        const resolved = Bun.resolveSync(path, importer ? dirname(importer) : resolveDir);
        return { path: resolved, external: !requiresSvelteCompilation(resolved) };
      });
    },
  }],
});
if (!result.success) throw new AggregateError(result.logs, 'Server component compilation failed');
const artifacts = new Map(result.outputs.filter((output) => output.kind === 'entry-point')
  .map((output) => [resolve(root, output.path), output]));
const code = await Promise.all(sourcePaths.map(async (sourcePath) => {
  const name = join(dirname(sourcePath), basename(sourcePath, extname(sourcePath)) + '.js');
  const artifact = artifacts.get(name);
  if (!artifact) throw new Error('Missing server component artifact: ' + sourcePath);
  return artifact.text();
}));
process.stdout.write(JSON.stringify(code));
`;

const renderProgram = `
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { render } from 'svelte/server';
import { fork } from 'svelte';
const { code, props, directory, importOnly } = await Bun.stdin.json();
if (typeof document !== 'undefined' || typeof window !== 'undefined') {
  throw new Error('Server rendering must start without DOM globals');
}
let forkRejected = false;
try { fork(() => {}); } catch { forkRejected = true; }
if (!forkRejected) throw new Error('Expected the real Svelte server runtime');
const entry = join(directory, 'component.ts');
await Bun.write(entry, code);
const component = await import(pathToFileURL(entry).href);
const output = importOnly ? '' : render(component.default, { props }).body;
if (typeof document !== 'undefined' || typeof window !== 'undefined') {
  throw new Error('Server component import installed DOM globals');
}
process.stdout.write(JSON.stringify(output));
`;

const packageRoot = resolve(import.meta.dir, '../..');
// Test source is immutable during a run. Cache compilation, never component instances or renders.
const serverSources = new Map<string, Promise<string>>();

function serializeServerInput(payload: Record<string, unknown>): string {
  return JSON.stringify(payload, (_key, value: unknown) => {
    if (typeof value === 'function' || typeof value === 'symbol') {
      throw new TypeError(
        'Server props must contain data; define callbacks and snippets in a Svelte fixture.',
      );
    }
    return value;
  });
}

/**
 * The `NODE_ENV` both children run under. The Svelte plugin compiles development code unless
 * `NODE_ENV` is `production`, but the runtime's `esm-env` picks its production build when `NODE_ENV`
 * is unset, as in a Playwright worker, and that build's server renderer crashes on the first
 * element of development code. Naming the mode keeps the compiler and the runtime in step.
 */
function serverNodeEnvironment(): 'development' | 'production' {
  return environmentConfiguration().nodeEnv === 'production' ? 'production' : 'development';
}

async function runServerProgram(
  program: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  // Through the hang guard, which kills a child that never exits after 120 s of awake time and
  // starts Bun with `--no-install`.
  const child = spawnWithHangGuard([process.execPath, '--eval', program], {
    cwd: packageRoot,
    env: { ...process.env, NODE_ENV: serverNodeEnvironment() },
    stdin: new TextEncoder().encode(serializeServerInput(payload)),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [status, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (status !== 0 || errors !== '')
    throw new Error(`Server execution failed (${status}): ${errors}`);
  return JSON.parse(output) as unknown;
}

type SvelteServerOptions = {
  conditions?: readonly string[];
};

function serverSourceKey(
  sourcePath: string,
  conditions: readonly string[],
  compilerRoot: string,
): string {
  return `${compilerRoot}\u0000${sourcePath}\u0000${JSON.stringify(conditions)}`;
}

function commonSourceDirectory(sourcePaths: readonly string[]): string {
  let directory = dirname(sourcePaths[0]!);
  for (const source of sourcePaths.slice(1)) {
    let path = relative(directory, source);
    while (isAbsolute(path) || path === '..' || path.startsWith('../')) {
      const parent = dirname(directory);
      if (parent === directory) throw new Error('Server fixtures must share a filesystem root');
      directory = parent;
      path = relative(directory, source);
    }
  }
  return directory;
}

function compileMissingSources(
  sourcePaths: readonly string[],
  conditions: readonly string[],
  compilerRoot: string,
): void {
  const missing = [...new Set(sourcePaths)].filter(
    (sourcePath) => !serverSources.has(serverSourceKey(sourcePath, conditions, compilerRoot)),
  );
  if (missing.length === 0) return;

  const bundle = runServerProgram(compileProgram, {
    sourcePaths: missing,
    root: commonSourceDirectory(missing),
    conditions,
    compilerRoot,
  });
  for (const [index, sourcePath] of missing.entries()) {
    const key = serverSourceKey(sourcePath, conditions, compilerRoot);
    const compilation = bundle
      .then((result) => {
        const code: unknown = Array.isArray(result) ? result[index] : undefined;
        if (typeof code !== 'string') throw new Error('Server compiler returned invalid output');
        return code;
      })
      .catch((error: unknown) => {
        serverSources.delete(key);
        throw error;
      });
    serverSources.set(key, compilation);
  }
}

/** Compile related fixtures together to share dependency transforms without sharing render state. */
export async function prepareSvelteServerSources(
  sourcePaths: readonly string[],
  options: SvelteServerOptions = {},
): Promise<void> {
  const paths = sourcePaths.map((sourcePath) => resolve(sourcePath));
  const conditions = [...(options.conditions ?? ['svelte'])];
  // The children keep this package's dependency resolution, but CSS scopes must use the
  // calling workspace's compilation root, just as its client preload does.
  const compilerRoot = process.cwd();
  compileMissingSources(paths, conditions, compilerRoot);
  await Promise.all(
    paths.map((sourcePath) =>
      serverSources.get(serverSourceKey(sourcePath, conditions, compilerRoot))!,
    ),
  );
}

/** Prepare one fixture, keeping the condition selection identical to its render. */
export async function prepareSvelteServerSource(
  sourcePath: string,
  options: SvelteServerOptions = {},
): Promise<void> {
  await prepareSvelteServerSources([sourcePath], options);
}

async function runServerComponent(
  sourcePath: string,
  props: Record<string, unknown>,
  importOnly: boolean,
  options: SvelteServerOptions,
): Promise<string> {
  const conditions = [...(options.conditions ?? ['svelte'])];
  const absolute = resolve(sourcePath);
  const compilerRoot = process.cwd();
  compileMissingSources([absolute], conditions, compilerRoot);
  const code = await serverSources.get(serverSourceKey(absolute, conditions, compilerRoot));
  if (code === undefined) throw new Error('Missing prepared server source: ' + sourcePath);
  const directory = await mkdtemp(join(packageRoot, 'node_modules/.svelte-ssr-'));
  try {
    const output = await runServerProgram(renderProgram, { code, props, directory, importOnly });
    if (typeof output !== 'string') throw new Error('Server renderer returned invalid output');
    return output;
  } finally {
    await rm(directory, { recursive: true });
  }
}

/** Compile and render source with the real server runtime in an isolated Bun process. */
export function renderSvelteOnServer(
  sourcePath: string,
  props: Record<string, unknown> = {},
  options: SvelteServerOptions = {},
): Promise<string> {
  return runServerComponent(sourcePath, props, false, options);
}

/**
 * Renders every listed component in one Bun process with the real server runtime. Unlike
 * `renderSvelteOnServer`, which bundles and renders one component per process, the modules they
 * share load once, so hundreds of components that import the same package take seconds. A source
 * given for a path is compiled in place of the file's own, with the file's path and relative
 * imports. A component that fails to import or render is reported by its own entry.
 */
const batchRenderProgram = `
import { sveltePlugin } from '@lostgradient/testing';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
const { entries, compilerRoot, outputPath } = await Bun.stdin.json();
if (typeof document !== 'undefined' || typeof window !== 'undefined') {
  throw new Error('Server rendering must start without DOM globals');
}
const sources = new Map(entries.filter((entry) => entry.source !== undefined)
  .map((entry) => [entry.sourcePath, entry.source]));
const escape = (path) => path.replaceAll(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
if (sources.size > 0) {
  Bun.plugin({
    name: 'replaced-svelte-sources',
    setup(builder) {
      builder.onLoad({ filter: new RegExp('^(?:' + [...sources.keys()].map(escape).join('|') + ')$') },
        ({ path }) => ({
          // Its own styles are injected, so they reach the rendered head with the body.
          contents: compile(sources.get(path), {
            generate: 'server', filename: path, rootDir: compilerRoot, css: 'injected', dev: false,
          }).js.code,
          loader: 'js',
        }));
    },
  });
}
Bun.plugin(sveltePlugin({ generate: 'server', rootDir: compilerRoot }));
// A component reports what its probe saw, and whatever it logs, with its own render.
let records = [];
let messages = [];
globalThis.__serverProbe = (key, value) => { records.push([key, value]); return value; };
for (const method of ['log', 'info', 'warn', 'error']) {
  console[method] = (...values) => { messages.push(method + ': ' + values.map(String).join(' ')); };
}
const results = [];
for (const { sourcePath } of entries) {
  records = [];
  messages = [];
  try {
    const component = await import(pathToFileURL(sourcePath).href);
    const { body, head } = render(component.default);
    results.push({ sourcePath, html: body, head, records, messages });
  } catch (error) {
    results.push({ sourcePath, error: String(error), records, messages });
  }
}
await Bun.write(outputPath, JSON.stringify(results));
process.exit(0);
`;

/** One component of a batch: its file, and the source to compile in its place, if any. */
export type ServerBatchEntry = { sourcePath: string; source?: string };

/** One component's server render, or why it has none. */
export type ServerBatchResult = {
  sourcePath: string;
  /** The server-rendered body; absent when the component failed. */
  html?: string;
  /** What the render put in the head, the replaced sources' own styles among it. */
  head?: string;
  error?: string;
  /** Each `globalThis.__serverProbe(key, value)` call the render made, in order. */
  records: [number, unknown][];
  /** What the component logged while rendering. */
  messages: string[];
};

/** Server-renders `entries`, in order, in one isolated Bun process. */
export async function renderSvelteBatchOnServer(
  entries: readonly ServerBatchEntry[],
): Promise<ServerBatchResult[]> {
  const directory = await mkdtemp(join(packageRoot, 'node_modules/.svelte-ssr-'));
  try {
    const outputPath = join(directory, 'results.json');
    const child = spawnWithHangGuard(
      [process.execPath, '--conditions', 'svelte', '--eval', batchRenderProgram],
      {
        cwd: packageRoot,
        env: { ...process.env, NODE_ENV: serverNodeEnvironment() },
        stdin: new TextEncoder().encode(
          JSON.stringify({
            entries: entries.map(({ sourcePath, source }) => ({
              sourcePath: resolve(sourcePath),
              source,
            })),
            compilerRoot: process.cwd(),
            outputPath,
          }),
        ),
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [status, errors] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
    ]);
    if (status !== 0 || errors !== '')
      throw new Error(`Server batch execution failed (${status}): ${errors}`);
    return (await Bun.file(outputPath).json()) as ServerBatchResult[];
  } finally {
    await rm(directory, { recursive: true });
  }
}

/** Evaluate the complete server component graph without installing DOM globals. */
export async function importSvelteOnServer(sourcePath: string): Promise<void> {
  await runServerComponent(sourcePath, {}, true, {});
}
