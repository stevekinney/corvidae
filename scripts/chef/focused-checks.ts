#!/usr/bin/env bun
// Chef focused checks: the per-pull-request gate (AGENTS.md "Gate on local checks") as one
// command, so a worker runs a single line before opening its pull request instead of
// reassembling the list from prose.
//
// Usage:
//   bun scripts/chef/focused-checks.ts [--base <rev>] [--json] [--dry-run] [--no-tests] [--pull-request]
//   bun scripts/chef/focused-checks.ts --check-receipt <saved --json result> --head <full SHA>
//   bun scripts/chef/focused-checks.ts --saved-result [--head <full SHA>] [--json]
//
// A completed run also saves its result at `tmp/chef/focused-checks/<commit>.json` (COR-2972,
// `saved-focused-result.ts`), so a lost command output is read back with `--saved-result`, which
// exits 0 only for a clean pass at that exact commit and never reports an interrupted or running
// attempt as one.
//
// `--no-tests` drops both test tiers and keeps the format, lint and type-check steps: the local
// half of the `fast-track` skill, matching what the `fast-track` label leaves running in CI.
//
// The changed set is every path that differs from the merge base with `--base` (default
// `origin/main`): committed, staged, unstaged and untracked. The plan, in order:
//   prettier        bunx prettier --check on the changed files that still exist
//   lint:root       bun run lint:root. With --pull-request, leave it to hosted CI for routine diffs.
//   typecheck:root  bun run typecheck:root, when a changed file is at the root or under scripts/
//   turbo           bunx turbo run lint typecheck, filtered to each changed workspace. Its
//                   dependents are left to CI (owner decision, 2026-12-23): the `ci` label's
//                   `--affected` job, or the full `main.yml` run for a branch without one.
//   tests           the direct tests only (owner decision, 2026-11-16): each changed
//                   `*.test.ts` file, and the test files beside each changed source file (same
//                   directory, same stem), plus the fast-lane tests `scripts/computed-path-tests.ts`
//                   lists for the changed paths, which read files by a path no sibling or import
//                   names. Never `affected-tests.ts`'s dependency graph, which
//                   hung over 60 minutes per run on a shared host. The selection is written as a
//                   manifest that narrows each workspace's own `test` lane (`tests`) and the root
//                   `test:self` lane (`tests:root`).
//   tests:isolated  the same set through the `test:slow` lanes (`tests:isolated`,
//                   `tests:root:isolated`), when it holds a *.integration.test.ts or
//                   *.slow.test.ts file
// A directly added or edited isolated test is accounted for in the result's `receipt` (COR-2918,
// `isolated-receipt.ts`): the commit the checks ran at, whether the tree was clean, each isolated
// test with its owning stage, and every isolated stage's exit. `--check-receipt` reads a saved
// `--json` result against the commit being delivered and fails for a test whose stage is missing,
// has no exit code, failed, ran at another commit or on a dirty tree.
// The full test evidence is CI on the pushed branch, run once per batch and never waited on.
// A change to a governed process document (AGENTS.md, .agents/skills, .claude/agents,
// .codex/agents) also selects every `*.test.ts` under `scripts/` whose source names that
// document's path or its directory prefix (the word budgets, moved rules, references, command
// spellings, charter), because no sibling test sits beside a Markdown file. An integration test
// that names it joins the isolated set.
// Tests under `components/examples/browser/fixture-support` are left to CI: their lane builds a curated site.
// Steps run one after another and a failure does not stop the rest. A diff of more than 3,000 added
// and deleted lines outside test files, or of more than 60 files, prints a warning suggesting a
// split; it never fails the run.
//
// With --json the result is {ok, steps: [{name, command, exitCode, signal?, hung?}], warnings} on
// standard output and the steps' own output goes to standard error. --dry-run prints the plan and
// runs nothing.
//
// A step a signal ends is reported as `<step>: killed by SIGTERM`, not as a failed test; a step with
// no result after an hour (`STEP_HANG_GUARD_MILLISECONDS`) is stopped and reported as hung.
//
// Workers never run a browser suite on the host (owner decision, 2026-11-13). The planned tiers
// never run the Playwright suites (`test:browser`), and the real-browser smoke tests skip unless
// `WEFT_BROWSER_SMOKE=1`, but a few `*.integration.test.ts` files launch Chromium unconditionally.
// When the direct set holds one, no lane runs it, and a warning line names it: only the full
// `main.yml` CI run does.
//
// Each step runs in a process group of its own. The hang guard, SIGTERM and SIGINT end the whole
// group (SIGTERM, then SIGKILL after a grace), so no turbo or `bun test` worker outlives its step;
// a signal to this command also names the step it interrupted.
//
// A change to a Cinder, Chat or Editor component also prints a warning naming the Chromium fixture
// specs (`components/*/browser/tests`) that cover it and the command that runs them, for
// whoever runs the design-review capture to run before dispatching the reviewer. A change to
// Cinder's styles, tokens or shared code, or one more than `FIXTURE_SPEC_LIMIT` specs name, gets
// the whole suite's command instead. No step runs them.
//
// Exit codes: 0 every step passed, 1 a step failed or the changed set could not be read,
// 2 invalid usage, 3 a step was killed by a signal, 4 a step hung. 3 and 4 outrank 1: a step that
// gave no verdict is not a test failure, and the run is incomplete.

import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { basename, join } from 'node:path';
import { discoverTestFiles } from '../../applications/playground/scripts/run-tests.ts';
import {
  narrowBunTestArguments,
  SELECTION_VARIABLE,
  writeManifest,
  type Manifest,
} from '../affected-tests-manifest.ts';
import { ISOLATED_SUFFIXES } from '../affected-tests.ts';
import { computedPathSpecs, computedPathTests } from '../computed-path-tests.ts';
import { terminateProcessGroup } from '../process-group.ts';
import { directoryGlob, workspaceParentDirectories } from '../workspace-directories.ts';
import {
  isolatedReceiptProblems,
  type DeliveryReceipt,
  type IsolatedTestReceipt,
} from './isolated-receipt.ts';
import {
  defaultRunner,
  describeError,
  emitResult,
  parseOptions,
  UsageError,
  type Runner,
} from './process-runner.ts';
import {
  beginAttempt,
  describeSavedResult,
  lookupSavedResult,
  saveCompleted,
} from './saved-focused-result.ts';
import { fileNames, sourceNames } from './verification-plan.ts';

export { UsageError };

/**
 * A diff above this many added plus deleted lines outside test files draws the split warning. Work
 * is sized by area at 500 to 2,000 changed lines, because tokens per changed line fall as a unit
 * grows (`.agents/skills/chef/references/planning-and-routing.md` "Sizing and splitting").
 */
export const LINE_LIMIT = 3000;
/** A diff above this many changed files draws the split warning. */
export const FILE_LIMIT = 60;

export interface WorkspaceReference {
  name: string;
  /** Repository-relative directory, without a trailing slash. */
  directory: string;
}

export interface PlannedStep {
  name: string;
  command: string[];
}

/**
 * Whether prettier can check `path`: it still exists and is not a symbolic link, which prettier
 * refuses when named explicitly (a skill linked into `.claude/skills` and `.codex/skills`).
 */
export function prettierReadable(root: string, path: string): boolean {
  const full = join(root, path);
  return existsSync(full) && !lstatSync(full).isSymbolicLink();
}

export interface PlanInput {
  changed: readonly string[];
  /** The changed files that still exist and are not symbolic links, which prettier can read. */
  existing: readonly string[];
  workspaces: readonly WorkspaceReference[];
  base: string;
  pullRequest?: boolean;
  /** The direct tests' manifest, written by the caller; absent when no test is selected. */
  direct?: DirectSelection | undefined;
}

/** The direct tests as the lanes see them: a written manifest and the lanes it reaches. */
export interface DirectSelection {
  /** The digest naming the manifest, which the lanes read from `CORVIDAE_TEST_SELECTION`. */
  digest: string;
  /** The `--filter` names of the workspaces holding a selected test. */
  filters: string[];
  /** Whether a selected test belongs to the root `test:self` lane. */
  root: boolean;
  /** Whether a selected test is an integration or slow test, which the isolated lanes run. */
  isolated: boolean;
}

const testSuffix = /\.test\.[cm]?[jt]sx?$/;
const browserFixtures = 'components/examples/browser/fixture-support/';

/** Whether `path` is a test file `bun test` would pick up. */
export function isTestFile(path: string): boolean {
  return testSuffix.test(path);
}

/**
 * The governed process documents, as the path or directory prefix a test names when it guards them.
 * No sibling test sits beside a Markdown file, so a change to one selects the tests that name it.
 */
export const governedPrefixes = [
  'AGENTS.md',
  '.agents/skills',
  '.claude/agents',
  '.codex/agents',
] as const;

/** The governed prefix a changed path falls under, if any. */
function governedPrefix(path: string): string | undefined {
  return governedPrefixes.find((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * The tests that guard the changed governed documents, derived from the tests themselves: every
 * `*.test.ts` under `scripts/` (`scriptTests` maps path to source) whose source names a changed
 * document's path or its governed prefix. Pure.
 */
export function documentGuardTests(
  changed: readonly string[],
  scriptTests: ReadonlyMap<string, string>,
): string[] {
  const named = new Set<string>();
  for (const path of changed) {
    const prefix = governedPrefix(path);
    if (prefix !== undefined) named.add(path).add(prefix);
  }
  if (named.size === 0) return [];
  return [...scriptTests]
    .filter(([, source]) => [...named].some((name) => source.includes(name)))
    .map(([path]) => path)
    .toSorted();
}

/**
 * The direct tests of a change (owner decision, 2026-11-16): each changed test file itself, plus
 * the test files beside each changed source file, in its directory and with its stem
 * (`a.ts` selects `a.test.ts`, `a.slow.test.ts` and `a.integration.test.ts`). The import graph is
 * never read. A changed governed document also selects the `scriptTests` that name it
 * (`documentGuardTests`). Of `testPaths`, the repository's test files, it also selects the
 * fast-lane tests `computedPathTests` lists for the change: a test that reads files by a path it
 * computes has no sibling to find it, so without the list a change to what it reads lands with
 * that test unrun (on 2026-11-29 a Cinder props change left `api-contract.test.ts` red on five
 * `main` runs). A path that no longer exists selects nothing. Pure given its inputs.
 */
export function directTests(
  changed: readonly string[],
  exists: (path: string) => boolean,
  scriptTests: ReadonlyMap<string, string> = new Map(),
  testPaths: Iterable<string> = [],
): string[] {
  const selected = new Set<string>();
  for (const { path } of computedPathTests(changed, testPaths))
    if (!ISOLATED_SUFFIXES.some((suffix) => path.endsWith(suffix)) && exists(path))
      selected.add(path);
  for (const test of documentGuardTests(changed.filter(exists), scriptTests))
    if (exists(test)) selected.add(test);
  for (const path of changed) {
    if (!exists(path) || path.endsWith('.md') || path.endsWith('.json')) continue;
    if (isTestFile(path)) {
      selected.add(path);
      continue;
    }
    const slash = path.lastIndexOf('/');
    const name = path.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    if (dot <= 0) continue;
    const stem = path.slice(0, slash + 1) + name.slice(0, dot);
    for (const kind of ['test', 'slow.test', 'integration.test'])
      for (const extension of new Set(['.ts', name.slice(dot)])) {
        const candidate = `${stem}.${kind}${extension}`;
        if (isTestFile(candidate) && exists(candidate)) selected.add(candidate);
      }
  }
  return [...selected].toSorted();
}

/**
 * The manifest that narrows the lanes to `tests`, with the lanes it reaches. A test inside a
 * package workspace is listed relative to it; every other test is a root test, relative to the
 * repository root. Tests under `components/examples/browser/fixture-support` are left to CI.
 */
export function directManifest(
  tests: readonly string[],
  workspaces: readonly WorkspaceReference[],
): { manifest: Manifest; filters: string[]; root: boolean; isolated: boolean } | undefined {
  const manifest: Manifest = { version: 1, workspaces: {} };
  const filters: string[] = [];
  let root = false;
  let isolated = false;
  for (const test of tests) {
    if (test.startsWith(browserFixtures)) continue;
    const owner = workspaceOf(test, workspaces);
    const packaged = owner !== undefined && !owner.directory.startsWith('scripts/');
    const key = packaged ? owner.directory : '.';
    const file = packaged ? test.slice(owner.directory.length + 1) : test;
    const entry = (manifest.workspaces[key] ??= { mode: 'partial', files: [] });
    entry.files.push(file);
    if (packaged) {
      if (!filters.includes(owner.name)) filters.push(owner.name);
    } else root = true;
    if (ISOLATED_SUFFIXES.some((suffix) => test.endsWith(suffix))) isolated = true;
  }
  if (Object.keys(manifest.workspaces).length === 0) return undefined;
  for (const entry of Object.values(manifest.workspaces)) entry.files.sort();
  return { manifest, filters: filters.toSorted(), root, isolated };
}

/**
 * The isolated tests among `tests`, each with the stage that runs it: a test inside a package
 * workspace runs in `tests:isolated`, any other in `tests:root:isolated`, as `directManifest` and
 * `planSteps` route them. Root admission is checked against `test:self:slow`; a test under
 * `components/examples/browser/fixture-support` has no stage here.
 */
async function isolatedTestReceipts(
  tests: readonly string[],
  workspaces: readonly WorkspaceReference[],
  readText: (path: string) => string | undefined = () => undefined,
): Promise<IsolatedTestReceipt[]> {
  return Promise.all(
    tests
      .filter(
        (test) =>
          !test.startsWith(browserFixtures) &&
          ISOLATED_SUFFIXES.some((suffix) => test.endsWith(suffix)),
      )
      .map(async (path) => {
        const owner = workspaceOf(path, workspaces);
        const packaged = owner !== undefined && !owner.directory.startsWith('scripts/');
        if (!packaged) {
          const admitted = await laneAdmits(readText('package.json'), path, '.', 'test:self:slow');
          return {
            path,
            stage: 'tests:root:isolated',
            ...(admitted === undefined ? {} : { admitted }),
          } as const;
        }
        const admitted = await laneAdmits(
          readText(`${owner.directory}/package.json`),
          path.slice(owner.directory.length + 1),
          owner.directory,
          'test:slow',
        );
        return {
          path,
          stage: 'tests:isolated',
          ...(admitted === undefined ? {} : { admitted }),
        } as const;
      }),
  ).then((receipts) => receipts.toSorted((a, b) => a.path.localeCompare(b.path)));
}

/**
 * Whether a workspace's `test:slow` script runs `file` (relative to the workspace directory): some
 * `bun-test-selected.ts` invocation in it must admit the file, because that wrapper treats a
 * selection it narrows to nothing as a successful no-op. Playground's custom runner has the same
 * selection contract, so it is admitted by its own discovery rather than a copied suffix rule.
 * `undefined` when the package or script cannot be read, which is no verdict.
 */
export async function laneAdmits(
  packageText: string | undefined,
  file: string,
  directory: string,
  scriptName: 'test:slow' | 'test:self:slow',
): Promise<boolean | undefined> {
  let script: unknown;
  try {
    script = (JSON.parse(packageText ?? '') as { scripts?: Record<string, unknown> }).scripts?.[
      scriptName
    ];
  } catch {
    return undefined;
  }
  if (typeof script !== 'string') return undefined;
  if (directory === 'applications/playground' && script === 'bun scripts/run-tests.ts --slow') {
    const slowTests = await discoverTestFiles('slow');
    return slowTests.some((test) => test.path === file);
  }
  const invocations = script
    .split('&&')
    .map((part) =>
      part
        .trim()
        .split(/\s+/)
        .map((token) => token.replaceAll(/['"]/gu, '')),
    )
    .map((tokens) => ({
      tokens,
      at: tokens.findIndex((token) => token.endsWith('bun-test-selected.ts')),
    }))
    .filter(({ at }) => at !== -1);
  if (invocations.length === 0) return undefined;
  return invocations.some(
    ({ tokens, at }) => narrowBunTestArguments(tokens.slice(at + 1), [file], directory) !== null,
  );
}

/** Whether a test's source launches a browser itself, with no environment gate in front of it. */
export function launchesBrowser(source: string): boolean {
  return (
    /\b(?:chromium|firefox|webkit)\.launch(?:PersistentContext)?\(/.test(source) &&
    !/\bskipIf\(/.test(source)
  );
}

/** The workspace owning `path`: the one with the longest directory prefix, if any. */
export function workspaceOf(
  path: string,
  workspaces: readonly WorkspaceReference[],
): WorkspaceReference | undefined {
  let owner: WorkspaceReference | undefined;
  for (const workspace of workspaces) {
    if (!path.startsWith(`${workspace.directory}/`)) continue;
    if (owner === undefined || workspace.directory.length > owner.directory.length)
      owner = workspace;
  }
  return owner;
}

/**
 * Whether `path` is a root file, lives under `scripts/`, or lives in the browser fixture workspace,
 * which the root type-check covers.
 */
export function touchesRootTypecheck(path: string): boolean {
  return !path.includes('/') || path.startsWith('scripts/') || path.startsWith(browserFixtures);
}

/** The task concurrency of the turbo lint and type-check step. */
const TURBO_CONCURRENCY = 2;

/** The focused-check steps for a change, in order. Pure. */
export function planSteps(input: PlanInput): PlannedStep[] {
  const steps: PlannedStep[] = [];
  if (input.existing.length > 0)
    steps.push({
      name: 'prettier',
      command: ['bunx', 'prettier', '--check', '--ignore-unknown', ...input.existing],
    });
  const rootTypecheck = input.changed.some(
    (path) =>
      touchesRootTypecheck(path) &&
      !(input.pullRequest === true && !path.includes('/') && path.endsWith('.md')),
  );
  const rootChange =
    rootTypecheck ||
    input.changed.some((path) => path.startsWith('.github/') || path.startsWith('configuration/'));
  if (input.pullRequest !== true || rootChange)
    steps.push({ name: 'lint:root', command: ['bun', 'run', 'lint:root'] });
  if (rootTypecheck)
    steps.push({
      name: 'typecheck:root',
      command: ['bun', 'run', 'typecheck:root'],
    });
  const names = [
    ...new Set(
      input.changed.flatMap((path) => {
        const owner = workspaceOf(path, input.workspaces);
        return owner === undefined ? [] : [owner.name];
      }),
    ),
  ].toSorted();
  if (names.length > 0)
    steps.push({
      name: 'turbo',
      command: [
        'bunx',
        'turbo',
        'run',
        'lint',
        'typecheck',
        `--concurrency=${TURBO_CONCURRENCY}`,
        // Never `...name`: CI checks the dependents, which for one component can be dozens of tasks.
        ...names.map((n) => `--filter=${n}`),
      ],
    });
  const direct = input.direct;
  if (direct === undefined) return steps;
  const filters = direct.filters.map((name) => `--filter=${name}`);
  const lanes = (isolated: boolean) => {
    const suffix = isolated ? ':isolated' : '';
    const extra = isolated ? ['--concurrency=1'] : [];
    const select = ['env', `${SELECTION_VARIABLE}=${direct.digest}`, 'bunx', 'turbo', 'run'];
    if (filters.length > 0)
      steps.push({
        name: `tests${suffix}`,
        command: [...select, isolated ? 'test:slow' : 'test', ...filters, ...extra],
      });
    if (direct.root)
      steps.push({
        name: `tests:root${suffix}`,
        command: [...select, isolated ? 'test:self:slow' : 'test:self', '--filter=//', ...extra],
      });
  };
  lanes(false);
  if (direct.isolated) lanes(true);
  return steps;
}

const testFile = /\.(?:test|spec|bench|playwright)\.[cm]?[jt]sx?$|(?:^|\/)tests?\//;

/** The size of a change as the warning judges it. */
export interface DiffSize {
  files: number;
  codeLines: number;
}

/**
 * The size of a change from `git diff --numstat` rows and the line counts of untracked files:
 * its file count and its added plus deleted lines outside test files.
 */
export function diffSize(numstat: string, untracked: Map<string, number>): DiffSize {
  const files = new Set<string>();
  let codeLines = 0;
  for (const row of numstat.split('\n')) {
    const [added, deleted, ...rest] = row.split('\t');
    const path = rest.join('\t');
    if (path === '') continue;
    files.add(path);
    if (!testFile.test(path)) codeLines += (Number(added) || 0) + (Number(deleted) || 0);
  }
  for (const [path, lines] of untracked) {
    files.add(path);
    if (!testFile.test(path)) codeLines += lines;
  }
  return { files: files.size, codeLines };
}

/** The split warnings for a change of `size`, none when it is within both limits. */
export function sizeWarnings(size: DiffSize): string[] {
  const warnings: string[] = [];
  if (size.codeLines > LINE_LIMIT)
    warnings.push(
      `diff is ${size.codeLines} added and deleted lines outside test files (over ${LINE_LIMIT}); consider splitting this pull request.`,
    );
  if (size.files > FILE_LIMIT)
    warnings.push(
      `diff touches ${size.files} files (over ${FILE_LIMIT}); consider splitting this pull request.`,
    );
  return warnings;
}

/** Above this many fixture specs for one change, advise a component-scoped visual check. */
export const FIXTURE_SPEC_LIMIT = 8;
/**
 * The sweep that mounts every Cinder component from the manifest. Named interaction specs leave
 * it out.
 */
export const FIXTURE_SWEEP_SPEC = 'components-sweep.playwright.ts';

/**
 * Cinder's source: core's, the examples workspace's, and each family workspace's extracted from
 * core (COR-2087), which is every `components/*` workspace but those named here.
 */
const cinderWorkspace = String.raw`^components\/(?!(?:chat|editor|terminal|tokens|foundation)\/)[^/]+\/src\/`;
const cinderSource = new RegExp(cinderWorkspace);
/** The shared source Cinder's components render with, which moved out of `components/core` (COR-2084). */
const foundationSource = 'components/foundation/src/';
const cinderComponent = new RegExp(String.raw`${cinderWorkspace}components\/([^/]+)\/`);
const editorComponent = /^components\/editor\/src\/lib\/components\/([^/]+)\//;

/**
 * The hosted Chromium fixture command for a change to a Cinder, Chat or Editor component,
 * or a component-scoped check when interaction specs cannot bound the change. Undefined when it
 * touches none of them. `specs` maps each spec's file name to its source. Pure.
 */
export function fixtureSpecAdvice(
  changed: readonly string[],
  specs: ReadonlyMap<string, string>,
): string | undefined {
  const cinder = new Set<string>();
  const others = new Set<string>();
  let shared = false;
  for (const path of changed) {
    if (testFile.test(path) || path.endsWith('.md')) continue;
    const cinderName = cinderComponent.exec(path)?.[1];
    const editorName = editorComponent.exec(path)?.[1];
    if (cinderName !== undefined) cinder.add(cinderName);
    else if (cinderSource.test(path) || path.startsWith(foundationSource)) shared = true;
    else if (editorName !== undefined) others.add(editorName);
    else if (path.startsWith('components/editor/src/')) others.add('editor');
    else if (path.startsWith('components/chat/src/')) others.add('chat');
  }
  if (!shared && cinder.size + others.size === 0) return undefined;
  const command = 'bun scripts/chef/targeted-run.ts';
  const components = (subject: string, slugs: readonly string[] = []) => {
    const selection = slugs.length === 0 ? '<affected-slug>[,<affected-slug>...]' : slugs.join(',');
    const instructions =
      slugs.length === 0
        ? ' Replace the template with comma-separated affected fixture slugs.'
        : '';
    return `${subject}. Check the affected components in CI with \`${command} --fixture-components ${selection}\`.${instructions} The scheduled \`main.yml\` run covers the full visual suite.`;
  };
  if (shared) return components("The change touches Cinder's styles, tokens or shared code");
  const names = [...cinder, ...others].toSorted();
  const selected = new Set<string>();
  for (const [spec, source] of specs) {
    const name = basename(spec);
    if (name === FIXTURE_SWEEP_SPEC || name === 'components.playwright.ts') continue;
    if (names.some((component) => fileNames(name, component))) selected.add(spec);
    else if ([...cinder].some((component) => sourceNames(source, component))) selected.add(spec);
  }
  const subject = `The change touches ${names.join(', ')}`;
  if (selected.size === 0) return components(`${subject}, which no fixture spec names`);
  if (selected.size > FIXTURE_SPEC_LIMIT)
    return components(
      `${subject}, which ${selected.size} fixture specs name`,
      others.size === 0 ? [...cinder].toSorted() : [],
    );
  const argumentsForSpecs = [...selected]
    .toSorted()
    .map((spec) => `--fixture-spec ${spec}`)
    .join(' ');
  return `${subject}. Check the Chromium fixtures in CI before the design-review capture with \`${command} ${argumentsForSpecs}\`.`;
}

/** Each package's Chromium fixture spec path and source. */
export function readFixtureSpecs(root: string): Map<string, string> {
  const specs = new Map<string, string>();
  for (const path of new Bun.Glob(
    '{components,packages}/*/browser/tests/*.{playwright,spec}.ts',
  ).scanSync({ cwd: root }))
    specs.set(path, readFileSync(join(root, path), 'utf8'));
  return specs;
}

/** Every `*.test.ts` file under `scripts/` and its source. */
export function readScriptTests(root: string): Map<string, string> {
  const tests = new Map<string, string>();
  for (const path of new Bun.Glob('scripts/**/*.test.ts').scanSync({ cwd: root }))
    if (!path.includes('node_modules/')) tests.set(path, readFileSync(join(root, path), 'utf8'));
  return tests;
}

/** Every tracked `*.test.ts` file, repository-relative. */
function readTestPaths(runner: Runner, root: string): string[] {
  return gitLines(runner, root, ['ls-files', '--', '*.test.ts']);
}

export interface StepResult {
  name: string;
  command: string;
  /** Null for a dry run, a step killed by a signal, and a step that produced no result. */
  exitCode: number | null;
  /** The signal that ended the step, such as `SIGTERM`. */
  signal?: string;
  /** Set when the step produced no result within the hang guard and was stopped. */
  hung?: true;
}

/** How a step ended without an exit code: by a signal, or by outliving the hang guard. */
export type StepEnd = { signal: string } | { hung: true };

/**
 * How long one step may run before it counts as hung. The heaviest step is a full test tier, which
 * takes tens of minutes on a loaded host, so the guard sits well above that.
 */
export const STEP_HANG_GUARD_MILLISECONDS = 60 * 60_000;

export interface FocusedDependencies {
  /** Runs the read-only git and selection commands. */
  runner?: Runner;
  /** A parent signal belongs to this invocation, including the gaps between steps. */
  interruption?: { signal?: NodeJS.Signals };
  /**
   * Runs one step's command with its output visible and returns its exit code, or how it ended
   * without one.
   */
  execute?: (
    command: string[],
    cwd: string,
    json: boolean,
  ) => number | StepEnd | Promise<number | StepEnd>;
  exists?: (path: string) => boolean;
  readText?: (path: string) => string | undefined;
  workspaces?: (root: string) => WorkspaceReference[];
  /** Writes the direct tests' manifest and returns its digest. */
  writeSelection?: (manifest: Manifest, root: string) => string;
  /** Each Chromium fixture spec's file name and source. */
  fixtureSpecs?: (root: string) => ReadonlyMap<string, string>;
  /** Each `*.test.ts` file under `scripts/` and its source, which a governed document change reads. */
  scriptTests?: (root: string) => ReadonlyMap<string, string>;
  /** Every tracked test file, which the computed-path rules select from. */
  testPaths?: (root: string) => string[];
  /** Progress lines; standard error by default. */
  log?: (line: string) => void;
  /** Saves the attempt marker and the completed result under `tmp/` (COR-2972). */
  saved?: {
    begin: (root: string, commit: string) => string | void;
    complete: (
      root: string,
      commit: string,
      result: { ok: boolean; clean: boolean; code: number } & Record<string, unknown>,
      attempt?: string,
    ) => void;
  };
}

/** Every workspace below `root`, named by its `package.json`. The root package is not one. */
export function discoverWorkspaceReferences(root: string): WorkspaceReference[] {
  const patterns = [
    `${directoryGlob(workspaceParentDirectories)}/*/package.json`,
    'scripts/groom/package.json',
  ];
  const found: WorkspaceReference[] = [];
  for (const pattern of patterns) {
    for (const match of new Bun.Glob(pattern).scanSync({ cwd: root })) {
      const directory = match.slice(0, -'/package.json'.length);
      try {
        const manifest = JSON.parse(readFileSync(join(root, match), 'utf8')) as { name?: string };
        if (manifest.name !== undefined) found.push({ name: manifest.name, directory });
      } catch {
        // A package.json that does not parse names no workspace; the root lint reports it.
      }
    }
  }
  return found;
}

/**
 * Runs one step to its end. A step the hang guard stopped is hung, and a step a signal ended is
 * that signal; only a step that exited has an exit code.
 */
export async function executeStep(
  command: string[],
  cwd: string,
  json: boolean,
  timeout: number = STEP_HANG_GUARD_MILLISECONDS,
): Promise<number | StepEnd> {
  const [program = '', ...rest] = command;
  // A process group of its own, so the guard and a signal end turbo and `bun test` workers too.
  const child = spawn(program, rest, {
    cwd,
    detached: true,
    stdio: ['ignore', json ? 2 : 'inherit', 'inherit'],
  });
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    child.once('exit', (code, signal) => resolve([code, signal]));
    child.once('error', reject);
  });
  const group = child.pid;
  if (group === undefined) {
    await exited.catch(() => undefined);
    return 127;
  }
  activeStep.group = group;
  let hung = false;
  let interrupted: NodeJS.Signals | undefined;
  const markInterrupted = (signal: NodeJS.Signals) => {
    interrupted ??= signal;
  };
  activeStep.interrupt = markInterrupted;
  const timer = setTimeout(() => {
    hung = true;
    void terminateProcessGroup(group);
  }, timeout);
  let result: number | StepEnd;
  try {
    const [code, signal] = await exited;
    result = hung ? { hung: true } : signal !== null ? { signal } : (code ?? 1);
  } finally {
    clearTimeout(timer);
    // What the step leaked (a worker still running) ends with it.
    await terminateProcessGroup(group);
    if (activeStep.interrupt === markInterrupted) {
      activeStep.group = undefined;
      activeStep.interrupt = undefined;
    }
  }
  return interrupted === undefined ? result : { signal: interrupted };
}

/** The step running now: its name for the interruption line, and the group to end. */
export const activeStep: {
  name?: string | undefined;
  group?: number | undefined;
  interrupt?: ((signal: NodeJS.Signals) => void) | undefined;
} = {};

/**
 * Ends the running step's process group after a signal to this command and says which step it
 * interrupted. Resolves to the exit code this command takes: 128 plus the signal number.
 */
export async function interruptActiveStep(
  signal: NodeJS.Signals,
  log: (line: string) => void = (line) => void process.stderr.write(`${line}\n`),
): Promise<number> {
  const { name, group } = activeStep;
  activeStep.interrupt?.(signal);
  log(
    `focused-checks: interrupted by ${signal} during ${name === undefined ? 'no step' : `step ${name}`}`,
  );
  if (group !== undefined) await terminateProcessGroup(group);
  return 128 + (constants.signals[signal] ?? 0);
}

function gitLines(runner: Runner, root: string, args: string[]): string[] {
  const result = runner(['git', ...args], { cwd: root });
  if (result.code !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim().split('\n').at(-1)}`);
  return result.stdout.split('\n').filter((line) => line !== '');
}

export interface FocusedResult {
  code: number;
  output: string;
}

/** Work deliberately left to the provider's full-suite audit, never counted as a local pass. */
export function broaderObligations(browserTests: readonly string[]): string[] {
  const obligations = [
    'Full CI remains required for transitive consumers, dynamic entrypoints, browser fixtures, and isolated tests not selected directly.',
  ];
  if (browserTests.length > 0)
    obligations.push(
      `${browserTests.join(', ')} require provider browser execution: the full \`main.yml\` CI run.`,
    );
  return obligations;
}

/** What one isolated stage did, in a few words for the result line. */
function stageOutcome(receipt: DeliveryReceipt, stage: string): string {
  const step = receipt.stages.find((entry) => entry.name === stage);
  if (step === undefined) return 'not planned';
  if (step.hung === true) return 'hung';
  if (step.signal !== undefined) return `killed by ${step.signal}`;
  return step.exitCode === null ? 'not run' : `exit ${step.exitCode}`;
}

/** The commit and tree state of a checkout at one moment; `''` and `false` when unreadable. */
interface CheckoutState {
  commit: string;
  clean: boolean;
}

function readCheckout(runner: Runner, root: string): CheckoutState {
  try {
    return {
      commit: gitLines(runner, root, ['rev-parse', 'HEAD'])[0] ?? '',
      clean: gitLines(runner, root, ['status', '--porcelain']).length === 0,
    };
  } catch {
    return { commit: '', clean: false };
  }
}

/**
 * The receipt the delivery gate reads (`isolated-receipt.ts`): the commit the checks ran at, whether
 * the tree matched it (both read before the first step and again after the last; a checkout that
 * changed in between vouches for nothing), the directly selected isolated tests and every isolated stage's outcome. A
 * commit or tree the runner cannot read gives `''` and `false`, which never vouch for a test.
 */
function buildReceipt(
  started: CheckoutState,
  ended: CheckoutState,
  isolatedTests: readonly IsolatedTestReceipt[],
  results: readonly StepResult[],
): DeliveryReceipt {
  // The results belong to the checkout the steps started in; one that moved or turned dirty by the
  // end tested nothing a single commit can vouch for.
  const held = started.commit !== '' && started.commit === ended.commit;
  const commit = held ? started.commit : '';
  const clean = held && started.clean && ended.clean;
  return {
    commit,
    clean,
    isolatedTests,
    stages: results
      .filter((step) => step.name.endsWith(':isolated'))
      .map(({ name, exitCode, signal, hung }) => ({
        name,
        exitCode,
        ...(signal === undefined ? {} : { signal }),
        ...(hung === undefined ? {} : { hung }),
      })),
  };
}

/** Plan, and unless `dryRun`, run the focused checks for the change at `root`. */
export async function runChecks(
  root: string,
  options: {
    base: string;
    json: boolean;
    dryRun: boolean;
    noTests?: boolean;
    pullRequest?: boolean;
  },
  dependencies: FocusedDependencies = {},
): Promise<FocusedResult> {
  const runner = dependencies.runner ?? defaultRunner;
  const execute = dependencies.execute ?? executeStep;
  const exists = dependencies.exists ?? ((path: string) => prettierReadable(root, path));
  const readText =
    dependencies.readText ??
    ((path: string) => {
      try {
        return readFileSync(join(root, path), 'utf8');
      } catch {
        return undefined;
      }
    });
  const workspaces = (dependencies.workspaces ?? discoverWorkspaceReferences)(root);
  const log = dependencies.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const warnings: string[] = [];
  const failure = (message: string): FocusedResult => ({
    code: 1,
    output: options.json
      ? JSON.stringify({ ok: false, steps: [], warnings, error: message })
      : message,
  });

  let changed: string[];
  let base: string;
  let size: DiffSize;
  try {
    base = gitLines(runner, root, ['merge-base', options.base, 'HEAD'])[0] ?? '';
    if (base === '')
      return failure(`focused-checks: no merge base between ${options.base} and HEAD.`);
    const tracked = gitLines(runner, root, ['diff', '--name-only', '--no-renames', base]);
    const untracked = gitLines(runner, root, ['ls-files', '--others', '--exclude-standard']);
    changed = [...new Set([...tracked, ...untracked])].toSorted();
    const untrackedLines = new Map(
      untracked.map((path) => [path, (readText(path) ?? '').split('\n').length] as const),
    );
    size = diffSize(
      gitLines(runner, root, ['diff', '--numstat', '--no-renames', base]).join('\n'),
      untrackedLines,
    );
  } catch (error) {
    return failure(`focused-checks: could not read the changed files (${describeError(error)}).`);
  }
  warnings.push(...sizeWarnings(size));
  const fixtureAdvice = fixtureSpecAdvice(
    changed,
    (dependencies.fixtureSpecs ?? readFixtureSpecs)(root),
  );
  if (fixtureAdvice !== undefined) warnings.push(fixtureAdvice);

  let testPaths: string[];
  try {
    testPaths = (dependencies.testPaths ?? ((at: string) => readTestPaths(runner, at)))(root);
  } catch (error) {
    return failure(`focused-checks: could not list the test files (${describeError(error)}).`);
  }
  const candidates = directTests(
    changed,
    exists,
    (dependencies.scriptTests ?? readScriptTests)(root),
    [...testPaths, ...changed],
  );
  const browserTests = candidates.filter(
    (path) =>
      ISOLATED_SUFFIXES.some((suffix) => path.endsWith(suffix)) &&
      launchesBrowser(readText(path) ?? ''),
  );
  const selected = directManifest(
    candidates.filter((path) => !browserTests.includes(path)),
    workspaces,
  );
  // `--no-tests` still names the isolated tests the change selects, so the receipt shows their stage
  // missing instead of listing none.
  const selectedTests = candidates.filter((path) => !browserTests.includes(path));
  const direct: DirectSelection | undefined =
    selected === undefined || options.noTests === true
      ? undefined
      : {
          digest: (dependencies.writeSelection ?? writeManifest)(selected.manifest, root),
          filters: selected.filters,
          root: selected.root,
          isolated: selected.isolated,
        };

  const directPaths = candidates.filter((path) => !browserTests.includes(path)).toSorted();
  const steps = planSteps({
    changed,
    existing: changed.filter(exists),
    workspaces,
    base,
    direct,
    pullRequest: options.pullRequest === true,
  });
  if (browserTests.length > 0)
    warnings.push(
      `${browserTests.join(', ')} launch a browser, which workers never run on the host, so no lane runs them; only the full \`main.yml\` CI run does.`,
    );
  const broader = broaderObligations(browserTests);
  // A rule's Playwright specifications run in CI alone; name each so the receipt carries it.
  for (const spec of computedPathSpecs(changed, exists))
    broader.push(
      `${spec} is related browser evidence for this change: run it in CI (\`bun scripts/chef/targeted-run.ts --e2e-spec ${spec.replace('applications/interborough/', '')}\`).`,
    );
  if (options.pullRequest && !steps.some((step) => step.name === 'lint:root'))
    broader.unshift('lint:root on the pull request must pass before merging.');
  const results: StepResult[] = [];
  const started = readCheckout(runner, root);
  const saved = dependencies.saved ?? { begin: beginAttempt, complete: saveCompleted };
  // A run that cannot save still runs; the saved result is a convenience, never a gate.
  const attempt = (action: () => void): void => {
    try {
      action();
    } catch (error) {
      log(`focused-checks: could not save the result (${describeError(error)})`);
    }
  };
  const saving = !options.dryRun && started.commit !== '';
  let attemptId: string | undefined;
  if (saving)
    attempt(() => {
      const begun = saved.begin(root, started.commit);
      if (typeof begun === 'string') attemptId = begun;
    });
  for (const step of steps) {
    if (dependencies.interruption?.signal !== undefined) break;
    const command = step.command.join(' ');
    if (options.dryRun) {
      results.push({ name: step.name, command, exitCode: null });
      continue;
    }
    log(`focused-checks: ${step.name}: ${command}`);
    activeStep.name = step.name;
    const executed = await execute(step.command, root, options.json);
    const parentSignal = dependencies.interruption?.signal;
    const ended = parentSignal === undefined ? executed : { signal: parentSignal };
    activeStep.name = undefined;
    results.push(
      typeof ended === 'number'
        ? { name: step.name, command, exitCode: ended }
        : { name: step.name, command, exitCode: null, ...ended },
    );
    if (parentSignal !== undefined) break;
  }
  const isolatedTests = await isolatedTestReceipts(selectedTests, workspaces, readText);
  for (const test of isolatedTests)
    if (test.admitted === false)
      warnings.push(
        `${test.path} is admitted by no test:slow invocation of its workspace, so the lane never runs it (bun-test-selected.ts reports that as success); it is not receipted as passed.`,
      );
  const receipt = buildReceipt(started, readCheckout(runner, root), isolatedTests, results);
  const failed = results.filter((step) => step.exitCode !== null && step.exitCode !== 0);
  const killed = results.filter((step) => step.signal !== undefined);
  const hung = results.filter((step) => step.hung === true);
  const interrupted = dependencies.interruption?.signal;
  const ok = interrupted === undefined && failed.length + killed.length + hung.length === 0;
  // A signal or a hang means a step gave no verdict, so it outranks a failure that did.
  const code =
    interrupted !== undefined || killed.length > 0
      ? 3
      : hung.length > 0
        ? 4
        : failed.length > 0
          ? 1
          : 0;
  const payload = {
    ok,
    steps: results,
    warnings,
    receipt,
    directTests: directPaths,
    broaderObligations: broader,
  };
  // Saved under the commit the run started at, with whether the tree held, so the result survives
  // a command whose output was lost. A checkout that moved or turned dirty has `clean: false`
  // (and an empty receipt commit), which a lookup reads as vouching for nothing; it is still saved
  // so the running marker never outlives the run.
  if (saving)
    attempt(() =>
      saved.complete(root, started.commit, { ...payload, code, clean: receipt.clean }, attemptId),
    );
  if (options.json) return { code, output: JSON.stringify(payload) };
  const named = (group: StepResult[]) => group.map((step) => step.name).join(', ');
  const summary = options.dryRun
    ? `focused-checks: dry run, ${results.length} steps planned`
    : `focused-checks: ${results.length - failed.length - killed.length - hung.length} passed, ${failed.length} failed${
        failed.length > 0 ? ` (${named(failed)})` : ''
      }${killed.length > 0 ? `, ${killed.length} killed by a signal` : ''}${
        hung.length > 0 ? `, ${hung.length} hung` : ''
      }`;
  const lines = [
    ...warnings.map((warning) => `focused-checks: warning: ${warning}`),
    ...(receipt.isolatedTests.length > 0
      ? [
          `focused-checks: ${receipt.isolatedTests.length} isolated test(s) at ${receipt.commit === '' ? 'an unknown commit' : receipt.commit}${receipt.clean ? '' : ' (working tree not clean)'}: ${receipt.isolatedTests
            .map(({ path, stage }) => `${path} (${stage}: ${stageOutcome(receipt, stage)})`)
            .join(', ')}`,
        ]
      : []),
    ...(directPaths.length > 0
      ? [`focused-checks: ${directPaths.length} direct test(s) selected: ${directPaths.join(', ')}`]
      : []),
    ...(options.dryRun ? results.map((step) => `  ${step.name}: ${step.command}`) : []),
    ...killed.map((step) => `focused-checks: ${step.name}: killed by ${step.signal}`),
    ...(interrupted !== undefined && killed.length === 0
      ? [`focused-checks: interrupted by ${interrupted} between steps`]
      : []),
    ...hung.map(
      (step) =>
        `focused-checks: ${step.name}: hung (no result within ${STEP_HANG_GUARD_MILLISECONDS / 60_000} minutes; stopped)`,
    ),
    ...broader.map((obligation) => `focused-checks: pending broader obligation: ${obligation}`),
    summary,
  ];
  return { code, output: lines.join('\n') };
}

function worktreeRoot(runner: Runner): string {
  const result = runner(['git', 'rev-parse', '--show-toplevel']);
  if (result.code !== 0) throw new UsageError('focused-checks.ts must run inside a Git checkout.');
  return result.stdout.trim();
}

/**
 * `--check-receipt`: read the `--json` result a worker saved and say whether its isolated tests
 * passed at `head`. Exit 0 when each did or none was directly edited, 1 otherwise.
 */
function checkReceiptFile(file: string, head: string): FocusedResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return {
      code: 1,
      output: `focused-checks: could not read the receipt ${file} (${describeError(error)}).`,
    };
  }
  const receipt =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as { receipt?: unknown }).receipt
      : undefined;
  const problems = isolatedReceiptProblems(receipt, head);
  return problems.length === 0
    ? { code: 0, output: `focused-checks: the receipt vouches for every isolated test at ${head}.` }
    : {
        code: 1,
        output: problems.map((problem) => `focused-checks: receipt: ${problem}`).join('\n'),
      };
}

export async function run(
  argv: string[],
  dependencies: FocusedDependencies = {},
  root?: string,
): Promise<FocusedResult> {
  const parsed = parseOptions(argv, {
    values: ['base', 'check-receipt', 'head'],
    flags: ['json', 'dry-run', 'no-tests', 'pull-request', 'saved-result'],
  });
  if (parsed.positionals.length > 0)
    throw new UsageError(
      'Usage: focused-checks.ts [--base <rev>] [--json] [--dry-run] [--no-tests] [--pull-request]\n       focused-checks.ts --check-receipt <result.json> --head <full SHA>\n       focused-checks.ts --saved-result [--head <full SHA>]',
    );
  if (parsed.flags.has('saved-result')) {
    const checkout = root ?? worktreeRoot(dependencies.runner ?? defaultRunner);
    const head =
      parsed.values['head'] ??
      (dependencies.runner ?? defaultRunner)(['git', 'rev-parse', 'HEAD'], {
        cwd: checkout,
      }).stdout.trim();
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head))
      throw new UsageError('--saved-result needs a full commit SHA (--head, or a readable HEAD).');
    const found = lookupSavedResult(checkout, head);
    return {
      code: found.status === 'passed' ? 0 : 1,
      output: parsed.flags.has('json')
        ? JSON.stringify({ commit: head, ...found })
        : describeSavedResult(head, found),
    };
  }
  const receiptFile = parsed.values['check-receipt'];
  if (receiptFile !== undefined) {
    const head = parsed.values['head'];
    if (head === undefined) throw new UsageError('--check-receipt needs --head <full SHA>.');
    return checkReceiptFile(receiptFile, head);
  }
  return runChecks(
    root ?? worktreeRoot(dependencies.runner ?? defaultRunner),
    {
      base: parsed.values['base'] ?? 'origin/main',
      json: parsed.flags.has('json'),
      dryRun: parsed.flags.has('dry-run'),
      noTests: parsed.flags.has('no-tests'),
      pullRequest: parsed.flags.has('pull-request'),
    },
    dependencies,
  );
}

if (import.meta.main) {
  let interruption: Promise<number> | undefined;
  const interrupted: { signal?: NodeJS.Signals } = {};
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, () => {
      interrupted.signal ??= signal;
      interruption ??= interruptActiveStep(signal);
    });
  try {
    const { code, output } = await run(Bun.argv.slice(2), { interruption: interrupted });
    emitResult(Bun.argv.slice(2), { code, output });
    process.exitCode = interruption === undefined ? code : await interruption;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
