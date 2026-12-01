#!/usr/bin/env bun
/**
 * Run only the tests a change can reach.
 *
 * `bun run check` calls `bun scripts/affected-tests.ts run`. This script finds the files that
 * differ from the merge base with `origin/main` (committed, staged, unstaged, and untracked),
 * selects the test files whose import graph reaches them (`affected-tests-selection.ts`), and runs
 * each workspace's own lanes through Turborepo:
 *
 * - A workspace selected whole (a fallback rule fired, or every test file was reached) runs its
 *   whole `test` lane.
 * - A workspace selected in part runs `test` with `CORVIDAE_TEST_SELECTION` set, so its runner
 *   narrows to the selected files.
 * - A workspace with nothing selected runs nothing.
 *
 * This is the quick tier. It never runs `test:coverage` (coverage is a report, `bun run coverage`,
 * with no floor), and it never runs the serial isolated lanes (`test:slow`,
 * `test:self:slow`), which hold the `*.slow.test.ts` and `*.integration.test.ts` files: tests that
 * start a process or an out-of-process service, and so depend on how loaded the host is. The
 * isolated lanes run, narrowed to the selection, only with `--isolated` or when a changed file is
 * itself one of those tests. Explicit `--fast-only` keeps both kinds out even when edited, apart from
 * the root lane `--isolated-chef` adds back for a Chef change (below).
 *
 * `--isolated-chef` is the one exception pull request CI makes: when a changed file is under
 * `scripts/chef/`, it also runs the root isolated lane (`test:self:slow`), narrowed to the files the
 * change reaches. Chef's delivery rules are enforced in its integration tests, so a change to a
 * rule that only those tests exercise otherwise merges untested and breaks the nightly (the
 * `deliver` landing test, after #1435).
 *
 * Usage:
 *   bun scripts/affected-tests.ts run [--isolated | --fast-only] [--isolated-chef] [--exclude <test file>]... [--base <rev>] [--changed <path>...]
 *   bun scripts/affected-tests.ts --explain [--base <rev>] [--changed <path>...]
 *   bun scripts/affected-tests.ts --json [--base <rev>] [--changed <path>...]
 *
 * `--changed` replaces the Git-derived changed set, which is how a dry run answers "what would a
 * change to this file select?". Exit codes: 0 success, 1 a lane failed, 2 invalid usage.
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import {
  analyzeSource,
  type SourceAnalysis,
  type SourceTree,
  type WorkspaceDescription,
} from './affected-tests-graph.ts';
import {
  buildManifest,
  repositoryRoot,
  SELECTION_VARIABLE,
  writeManifest,
} from './affected-tests-manifest.ts';
import {
  selectTests,
  type Reason,
  type Selection,
  type WorkspaceSelection,
} from './affected-tests-selection.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';
import { exportSourceTarget } from './workspace-exports.ts';

// --- Workspace discovery ----------------------------------------------------------------------

interface PackageManifest {
  name?: string;
  workspaces?: string[];
  exports?: unknown;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/** The scripts `check` and `validate` run, whose entrypoints are lane machinery. */
const LANE_SCRIPTS = new Set([
  'test',
  'test:slow',
  'test:coverage',
  'test:self',
  'test:self:slow',
  'test:browser-fixtures',
]);

export function stringExports(exportsField: unknown): Record<string, string> | null {
  if (typeof exportsField !== 'object' || exportsField === null || Array.isArray(exportsField)) {
    return null;
  }
  const entries = Object.entries(exportsField).map(([subpath, target]) => [
    subpath,
    exportSourceTarget(target),
  ]);
  if (!entries.every(([, target]) => target !== null)) return null;
  return Object.fromEntries(entries);
}

/** The preload files a workspace's `bunfig*.toml` files and `--preload` flags name. */
function preloadFiles(
  tree: SourceTree,
  directory: string,
  testScripts: readonly string[],
  exists: (path: string) => boolean,
): string[] {
  const found = new Set<string>();
  const add = (base: string, path: string) => {
    found.add(join(base, path).replace(/^\.\//, '').split('\\').join('/'));
  };
  for (const treePath of tree.paths) {
    if (!treePath.startsWith(directory === '' ? '' : `${directory}/`)) continue;
    const entry = directory === '' ? treePath : treePath.slice(directory.length + 1);
    if (entry.includes('/') || !/^bunfig.*\.toml$/.test(entry)) continue;
    try {
      const parsed = Bun.TOML.parse(tree.read(treePath) ?? '') as {
        test?: { preload?: string | string[] };
        preload?: string | string[];
      };
      const listed = parsed.test?.preload ?? parsed.preload ?? [];
      for (const path of typeof listed === 'string' ? [listed] : listed) add(directory, path);
    } catch {
      // A bunfig that does not parse cannot name a preload; Bun itself rejects it when it runs.
    }
  }
  for (const script of testScripts) {
    for (const match of script.matchAll(/--preload[= ]\s*['"]?([^\s'"]+)/g)) {
      if (match[1] !== undefined) add(directory, match[1]);
    }
  }
  return [...found].filter(exists);
}

/** Describe workspaces from the source tree the selector will actually inspect. */
export function discoverWorkspacesInTree(
  tree: SourceTree,
  exists: (path: string) => boolean = (path) => tree.paths.has(path),
): WorkspaceDescription[] {
  const rootManifest = JSON.parse(tree.read('package.json') ?? '{}') as PackageManifest;
  const directories = new Set<string>(['']);
  for (const pattern of rootManifest.workspaces ?? []) {
    const manifestPattern = new Bun.Glob(`${pattern}/package.json`);
    for (const path of tree.paths)
      if (manifestPattern.match(path)) directories.add(path.slice(0, -'/package.json'.length));
  }
  const manifests = [...directories].map((directory) => ({
    directory,
    manifest: JSON.parse(tree.read(join(directory, 'package.json')) ?? '{}') as PackageManifest,
  }));
  const names = new Set(manifests.map(({ manifest }) => manifest.name));
  return manifests.map(({ directory, manifest }) => {
    const testScripts = Object.entries(manifest.scripts ?? {})
      .filter(([name]) => LANE_SCRIPTS.has(name))
      .map(([, script]) => script);
    const declared = [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.peerDependencies,
      manifest.optionalDependencies,
    ].flatMap((group) => Object.keys(group ?? {}));
    return {
      name: manifest.name ?? directory,
      directory,
      dependencies: declared.filter((name) => names.has(name)),
      exports: stringExports(manifest.exports),
      preloads: preloadFiles(tree, directory, testScripts, exists),
      testScripts,
    };
  });
}

export function discoverWorkspaces(root: string = repositoryRoot): WorkspaceDescription[] {
  const rootManifest = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as PackageManifest;
  const paths = new Set<string>(['package.json']);
  for (const pattern of rootManifest.workspaces ?? []) {
    for (const match of new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root })) {
      const directory = match.slice(0, -'/package.json'.length);
      paths.add(match);
      for (const entry of readdirSync(join(root, directory)))
        if (/^bunfig.*\.toml$/.test(entry)) paths.add(join(directory, entry));
    }
  }
  return discoverWorkspacesInTree(
    {
      paths,
      read: (path) =>
        existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined,
    },
    (path) => existsSync(join(root, path)),
  );
}

// --- Git ---------------------------------------------------------------------------------------

function git(root: string, args: string[]): string {
  const result = Bun.spawnSync(['git', '-C', root, ...args], {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

/** The merge base with `origin/main`, which is the base `--affected` compares against too. */
export function mergeBase(root: string, base: string = 'origin/main'): string {
  return git(root, ['merge-base', base, 'HEAD']).trim();
}

/**
 * Every path that differs from `base` in the working tree: committed, staged, and unstaged edits
 * (a rename counts as a deletion and an addition) plus untracked files that are not ignored.
 */
export function changedFiles(root: string, base: string): string[] {
  const tracked = lines(git(root, ['diff', '--name-only', '--no-renames', base]));
  const untracked = lines(git(root, ['ls-files', '--others', '--exclude-standard']));
  return [...new Set([...tracked, ...untracked])].toSorted();
}

/** Every tracked or untracked-but-not-ignored file that exists in the working tree. */
export function listTree(root: string): SourceTree {
  const listed = lines(git(root, ['ls-files', '--cached', '--others', '--exclude-standard']));
  const paths = new Set(listed.filter((path) => existsSync(join(root, path))));
  return {
    paths,
    read(path) {
      try {
        return readFileSync(join(root, path), 'utf8');
      } catch {
        return undefined;
      }
    },
  };
}

/** Cache syntax analysis only. Resolution always uses the current path set and workspace graph. */
export function sourceAnalysisCache(root: string, directory: string) {
  type Entry = { digest: string; analysis: SourceAnalysis };
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const version = hash(
    `${Bun.version} ${Bun.revision}\n${readFileSync(join(root, 'scripts/affected-tests-graph.ts'), 'utf8')}`,
  );
  const file = join(directory, 'source-analysis.json');
  let previous: Record<string, Entry> = Object.create(null);
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      version: string;
      entries: Record<string, Entry>;
      checksum: string;
    };
    const validEntry = (entry: Entry) =>
      typeof entry?.digest === 'string' &&
      entry.analysis !== null &&
      typeof entry.analysis === 'object' &&
      ['specifiers', 'typeSpecifiers', 'computedPathExtensions', 'pathLiterals'].every((key) => {
        const value = entry.analysis[key as keyof SourceAnalysis];
        return Array.isArray(value) && value.every((item) => typeof item === 'string');
      }) &&
      ['scansFileSystem', 'scansRepository', 'bundlesCode', 'importsDynamically'].every(
        (key) => typeof entry.analysis[key as keyof SourceAnalysis] === 'boolean',
      );
    if (
      saved.version === version &&
      saved.entries !== null &&
      typeof saved.entries === 'object' &&
      !Array.isArray(saved.entries) &&
      Object.values(saved.entries).every(validEntry) &&
      saved.checksum === hash(JSON.stringify(saved.entries))
    )
      previous = saved.entries;
  } catch {
    // A missing or interrupted cache is an ordinary cold run.
  }
  const entries: Record<string, Entry> = Object.create(null);
  return {
    analyze: (path: string, source: string): SourceAnalysis => {
      const digest = hash(source);
      const prior = Object.hasOwn(previous, path) ? previous[path] : undefined;
      const analysis = prior?.digest === digest ? prior.analysis : analyzeSource(path, source);
      entries[path] = { digest, analysis };
      return analysis;
    },
    save: () => {
      mkdirSync(directory, { recursive: true });
      const temporary = join(directory, `source-analysis.${process.pid}.json`);
      writeFileSync(
        temporary,
        JSON.stringify({ version, entries, checksum: hash(JSON.stringify(entries)) }),
      );
      renameSync(temporary, file);
    },
  };
}

// --- Reporting ---------------------------------------------------------------------------------

function describeReason(reason: Reason): string {
  if (reason.kind === 'changed') return 'changed';
  if (reason.kind === 'fallback') return `fallback: ${reason.rule}`;
  const [, ...path] = reason.chain;
  return `imports ${path.join(' <- ')}`;
}

/** The test files a package-level `--affected` run would have run, for comparison. */
export function packageLevelTestCount(selection: Selection): {
  workspaces: string[];
  tests: number;
} {
  const affected = new Set(selection.affectedWorkspaces);
  const counted = selection.workspaces.filter((workspace) => affected.has(workspace.name));
  return {
    workspaces: counted.map((workspace) => workspace.name),
    tests: counted.reduce((sum, workspace) => sum + workspace.total, 0),
  };
}

export function explain(selection: Selection, changed: readonly string[]): string {
  const output: string[] = [`changed files (${changed.length}):`, ...changed.map((p) => `  ${p}`)];
  if (selection.repositoryRule !== null) {
    output.push('', `repository-wide fallback: ${selection.repositoryRule}`);
  }
  let selected = 0;
  let total = 0;
  for (const workspace of selection.workspaces) {
    selected += workspace.tests.size;
    total += workspace.total;
    if (workspace.mode === 'none') continue;
    output.push(
      '',
      `${workspace.name} (${workspace.directory === '' ? '.' : workspace.directory}): ${workspace.mode}, ${workspace.tests.size} of ${workspace.total} test files`,
    );
    const shown = [...workspace.tests].slice(0, workspace.mode === 'full' ? 3 : 60);
    for (const [path, reason] of shown) output.push(`  ${path}  [${describeReason(reason)}]`);
    if (shown.length < workspace.tests.size) {
      output.push(`  ... and ${workspace.tests.size - shown.length} more with the same reasons`);
    }
  }
  const before = packageLevelTestCount(selection);
  output.push(
    '',
    `selected ${selected} of ${total} test files`,
    `package-level --affected would run ${before.tests} test files across ${before.workspaces.length} workspaces`,
  );
  return output.join('\n');
}

/** A machine-readable selection explanation, including every deliberately unselected test. */
export function explainJson(selection: Selection, changed: readonly string[]) {
  const selected = new Set<string>();
  const obligations = selection.workspaces.flatMap((workspace) =>
    [...workspace.tests].map(([path, reason]) => {
      selected.add(path);
      return { path, workspace: workspace.name, reason: describeReason(reason) };
    }),
  );
  const exclusions = selection.workspaces.flatMap((workspace) =>
    workspace.allTests
      .filter((path) => !selected.has(path))
      .map((path) => ({
        path,
        workspace: workspace.name,
        reason:
          'no static import, path-literal, fallback, or workspace rule reaches this changed input',
      })),
  );
  return {
    changed: [...changed],
    repositoryRule: selection.repositoryRule,
    obligations,
    exclusions,
    coverage:
      'The full CI suite remains the audit reference; this is a direct-selection explanation.',
  };
}

// --- Running -----------------------------------------------------------------------------------

export function turbo(
  args: string[],
  environment: Record<string, string | undefined>,
  root: string,
): number {
  const result = Bun.spawnSync([join(root, 'node_modules/.bin/turbo'), 'run', ...args], {
    cwd: root,
    env: environment,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  return result.exitCode ?? 1;
}

export interface Invocation {
  tasks: string[];
  filters: string[];
  /** Whether the runners narrow themselves by the manifest. */
  narrowed: boolean;
  extra: string[];
}

/** The file suffixes of the isolated lanes, which the quick tier skips. */
export const ISOLATED_SUFFIXES = ['.slow.test.ts', '.integration.test.ts'] as const;

/**
 * The selection without the `excluded` test files. A workspace that loses a file but keeps others
 * runs narrowed (`partial`); one that loses them all runs nothing (`none`).
 */
export function excludeTests(selection: Selection, excluded: readonly string[]): Selection {
  if (excluded.length === 0) return selection;
  const drop = new Set(excluded);
  return {
    ...selection,
    workspaces: selection.workspaces.map((workspace) => {
      const tests = new Map([...workspace.tests].filter(([path]) => !drop.has(path)));
      if (tests.size === workspace.tests.size) return workspace;
      return { ...workspace, tests, mode: tests.size === 0 ? 'none' : 'partial' };
    }),
  };
}

/** Whether `--isolated-chef` adds the root isolated lane: a changed file is under `scripts/chef/`. */
export function touchesChef(changed: readonly string[]): boolean {
  return changed.some((path) => path.startsWith('scripts/chef/'));
}

/** Explicit lane selection takes precedence over detecting a changed isolated test. */
export function shouldRunIsolatedTests(changed: readonly string[], isolated?: boolean): boolean {
  return (
    isolated ?? changed.some((path) => ISOLATED_SUFFIXES.some((suffix) => path.endsWith(suffix)))
  );
}

/**
 * The turbo invocations that run a selection: the fast lanes, then, with `isolated`, the serial
 * isolated lanes. With `isolatedRoot` and not `isolated`, only the root isolated lane follows the
 * fast lanes.
 *
 * Workspaces selected whole run their whole `test` lane; workspaces selected in part run `test`
 * narrowed by the manifest. Neither measures coverage. The root lanes (`test:self`, and the browser
 * fixtures' `test:browser-fixtures`) always run narrowed, since `--filter=//` is the one filter
 * that reaches root tasks.
 */
export function planInvocations(
  selection: Selection,
  options: { isolated?: boolean; isolatedRoot?: boolean } = {},
): Invocation[] {
  const isolated = options.isolated === true;
  const packages = selection.workspaces.filter(
    (workspace) => workspace.runsFrom === 'workspace' && workspace.mode !== 'none',
  );
  const rootSelected = selection.workspaces.some(
    (workspace) => workspace.directory === '' && workspace.mode !== 'none',
  );
  const fixturesNeeded = selection.workspaces.some(
    (workspace) =>
      workspace.runsFrom === 'root' &&
      workspace.directory !== '' &&
      (workspace.mode !== 'none' || selection.affectedWorkspaces.includes(workspace.name)),
  );
  const filters = (group: WorkspaceSelection[]) =>
    group.map((workspace) => `--filter=${workspace.name}`);
  const full = packages.filter((workspace) => workspace.mode === 'full');
  const partial = packages.filter((workspace) => workspace.mode === 'partial');

  const fast: Invocation[] = [];
  const slow: Invocation[] = [];
  if (full.length > 0) {
    fast.push({ tasks: ['test'], filters: filters(full), narrowed: false, extra: [] });
    slow.push({
      tasks: ['test:slow'],
      filters: filters(full),
      narrowed: false,
      extra: ['--concurrency=1'],
    });
  }
  if (partial.length > 0) {
    fast.push({ tasks: ['test'], filters: filters(partial), narrowed: true, extra: [] });
    slow.push({
      tasks: ['test:slow'],
      filters: filters(partial),
      narrowed: true,
      extra: ['--concurrency=1'],
    });
  }
  if (rootSelected || fixturesNeeded) {
    fast.push({
      tasks: [
        ...(rootSelected ? ['test:self'] : []),
        ...(fixturesNeeded ? ['test:browser-fixtures'] : []),
      ],
      filters: ['--filter=//'],
      narrowed: true,
      extra: [],
    });
  }
  const rootSlow: Invocation[] = rootSelected
    ? [
        {
          tasks: ['test:self:slow'],
          filters: ['--filter=//'],
          narrowed: true,
          extra: ['--concurrency=1'],
        },
      ]
    : [];
  if (isolated) return [...fast, ...slow, ...rootSlow];
  return options.isolatedRoot === true ? [...fast, ...rootSlow] : fast;
}

function run(
  root: string,
  selection: Selection,
  options: { isolated: boolean; isolatedRoot: boolean },
): number {
  const plan = planInvocations(selection, options);
  if (plan.length === 0) {
    console.log(
      'affected-tests: no test file is reachable from the changed files; nothing to run.',
    );
    return 0;
  }
  const digest = writeManifest(buildManifest(selection), root);
  for (const step of plan) {
    const environment = { ...process.env };
    delete environment[SELECTION_VARIABLE];
    if (step.narrowed) environment[SELECTION_VARIABLE] = digest;
    const label = step.narrowed ? `narrowed by selection ${digest}` : 'whole workspaces';
    console.log(
      `\naffected-tests: turbo run ${[...step.tasks, ...step.filters, ...step.extra].join(' ')} (${label})`,
    );
    const exitCode = turbo([...step.tasks, ...step.filters, ...step.extra], environment, root);
    if (exitCode !== 0) return exitCode;
  }
  return 0;
}

// --- Command line ------------------------------------------------------------------------------

function parseArguments(argumentsList: readonly string[]) {
  const options = {
    command: 'run',
    base: null as string | null,
    changed: null as string[] | null,
    isolated: undefined as boolean | undefined,
    isolatedChef: false,
    exclude: [] as string[],
  };
  let mode: string | null = null;
  for (let index = 0; index < argumentsList.length; index += 1) {
    const token = argumentsList[index] as string;
    if (token === 'run') mode = 'run';
    else if (token === '--explain') mode = 'explain';
    else if (token === '--json') mode = 'json';
    else if (token === '--isolated') options.isolated = true;
    else if (token === '--fast-only') options.isolated = false;
    else if (token === '--isolated-chef') options.isolatedChef = true;
    else if (token === '--exclude') options.exclude.push(argumentsList[++index] ?? '');
    else if (token === '--base') options.base = argumentsList[++index] ?? null;
    else if (token === '--changed') {
      options.changed = [];
      while (index + 1 < argumentsList.length && !argumentsList[index + 1]!.startsWith('--')) {
        options.changed.push(argumentsList[++index] as string);
      }
    } else throw new Error(`unknown argument: ${token}`);
  }
  options.command = mode ?? 'explain';
  return options;
}

async function main(): Promise<number> {
  let options: ReturnType<typeof parseArguments>;
  try {
    options = parseArguments(Bun.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 2;
  }
  const root = repositoryRoot;
  const workspaces = discoverWorkspaces(root);
  const changed =
    options.changed ?? changedFiles(root, mergeBase(root, options.base ?? 'origin/main'));
  const cache = sourceAnalysisCache(
    root,
    rootScriptEnvironment()['CORVIDAE_SOURCE_ANALYSIS_CACHE'] ??
      join(root, '.cache', 'affected-tests'),
  );
  const selection = excludeTests(
    selectTests({ changed, tree: listTree(root), workspaces, analyze: cache.analyze }),
    options.exclude,
  );
  cache.save();

  if (options.command === 'json') {
    console.log(JSON.stringify(explainJson(selection, changed), null, 2));
    return 0;
  }
  if (options.command === 'explain') {
    console.log(explain(selection, changed));
    return 0;
  }
  const isolated = shouldRunIsolatedTests(changed, options.isolated);
  const isolatedRoot = !isolated && options.isolatedChef && touchesChef(changed);
  console.log(explain(selection, changed));
  console.log(
    isolated
      ? '\naffected-tests: running the isolated lanes too (--isolated, or a changed file is a slow or integration test).'
      : isolatedRoot
        ? '\naffected-tests: quick tier, plus the reached root slow and integration tests (--isolated-chef, and a changed file is under scripts/chef/).'
        : '\naffected-tests: quick tier; the isolated lanes (*.slow.test.ts, *.integration.test.ts) run in bun run validate, or here with --isolated.',
  );
  return run(root, selection, { isolated, isolatedRoot });
}

if (import.meta.main) process.exitCode = await main();
