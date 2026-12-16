/**
 * Ratchet on how long a default-gate test may take. It runs on demand, as one step of `bun run
 * release:check` (through `bun run check:test-durations`), never in `bun run validate`, because a
 * wall-time budget depends on host load.
 *
 * Bun applies a 5-second budget to every test. A test that does seconds of real
 * work (spawning processes, bundling, git, instrumented loops) sits near that
 * limit on an idle host, and host contention then multiplies its wall time past
 * it, so whichever such test is on the clock fails `bun run validate` in a
 * package the change never touched (COR-1499).
 *
 * The fast lane of each workspace (`test`, run through
 * `scripts/bun-test-junit.ts`) writes JUnit XML to `test-output/junit/`. This
 * guard reads those reports after `bun run test` and enforces:
 *
 *   - a test that took longer than `BUDGET_MILLISECONDS` fails the check unless
 *     it is listed in `scripts/test-duration-allowlist.json`;
 *   - an allowlisted test that is gone, or that took less than
 *     `STALE_FLOOR_MILLISECONDS`, fails the check as stale, so the allowlist can
 *     only shrink. The floor is half the budget rather than the budget itself:
 *     durations move with host load in both directions, and an entry that sits
 *     at 1.9 s on one run and 2.1 s on the next must not flip the guard;
 *   - a workspace whose `test` script is wrapped must have a report, so a run
 *     that skipped it cannot pass unnoticed;
 *   - a workspace that carries `*.slow.test.ts` files must exclude them from
 *     `test` and define `test:slow`, the serial lane that still runs them in
 *     `bun run validate`. Slow correctness tests live there instead of in the
 *     allowlist;
 *   - every root `*.slow.test.ts` file must be named by a pattern in `test:self:slow`, because the
 *     fast lane ignores slow test files wherever it looks: a slow file the slow lane does
 *     not list would run in no lane and leave the gate unnoticed;
 *   - `*.integration.test.ts` files (a test that starts a process or an out-of-process service,
 *     which `check-test-process-spawns.ts` requires) follow the same two rules: `test` ignores
 *     them and the slow lane runs them. They stay in `test:coverage`, which runs only in
 *     `bun run validate`.
 *
 * Entries are keyed `<workspace> :: <file> :: <classname> :: <name>` using the
 * report's own `file`, `classname` and `name` attributes. `--shrink` rewrites
 * the allowlist without its stale entries. `--seed` writes the first allowlist
 * from the current reports and refuses to run once one exists, so the list
 * cannot grow by regeneration: adding an entry afterwards is a reviewed edit.
 *
 * Blind spots: only the fast lane is measured; work done at module scope (an
 * `await` outside any test) is not attributed to a test; a report is only as
 * current as the last run, and turbo restores it from cache on a cache hit.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { workspaceParentDirectories } from './workspace-directories.ts';

export const BUDGET_MILLISECONDS = 2000;
export const STALE_FLOOR_MILLISECONDS = BUDGET_MILLISECONDS / 2;
export const SLOW_LANE_SUFFIX = '.slow.test.ts';
/** Tests that start a process or an out-of-process service; they share the slow lane. */
export const INTEGRATION_LANE_SUFFIX = '.integration.test.ts';
const WRAPPER_NAMES = ['bun-test-junit.ts', 'run-tests.ts'];
const RUNNER_NAME = 'run-tests.ts';

const root = join(import.meta.dir, '..');
const ALLOWLIST_PATH = join(root, 'scripts', 'test-duration-allowlist.json');
const WORKSPACE_DIRECTORIES = [...workspaceParentDirectories];
/**
 * Workspaces whose lanes the root scripts run (`test:browser-fixtures`, `test:self:slow`) because
 * the workspace has no `scripts` field of its own. The root workspace owns their test files.
 */
const ROOT_LANE_WORKSPACES = ['testing/browser-fixtures'];
const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  'build',
  'dist',
  'artifacts',
  'coverage',
  'playwright-report',
  'test-results',
  'test-output',
]);

export interface MeasuredTest {
  key: string;
  milliseconds: number;
}

const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&apos;': "'",
};

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/g, (_match, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&(?:lt|gt|amp|quot|apos);/g, (entity) => ENTITIES[entity] ?? entity);
}

function attributesOf(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) {
    attributes.set(match[1]!, decodeEntities(match[2]!));
  }
  return attributes;
}

/** Every `<testcase>` of one JUnit report as a keyed duration. A repeated key keeps its slowest run. */
export function parseJunit(workspace: string, xml: string): MeasuredTest[] {
  const slowest = new Map<string, number>();
  for (const match of xml.matchAll(/<testcase\b[^>]*>/g)) {
    const attributes = attributesOf(match[0]);
    const seconds = Number(attributes.get('time') ?? '0');
    if (!Number.isFinite(seconds)) continue;
    const key = [
      workspace,
      attributes.get('file') ?? '',
      attributes.get('classname') ?? '',
      attributes.get('name') ?? '',
    ].join(' :: ');
    slowest.set(key, Math.max(slowest.get(key) ?? 0, seconds * 1000));
  }
  return [...slowest].map(([key, milliseconds]) => ({ key, milliseconds }));
}

export interface DurationFindings {
  overBudget: MeasuredTest[];
  stale: { key: string; reason: string }[];
}

/**
 * Judge measured tests against the allowlist. `coveredWorkspaces` limits the stale check to the
 * workspaces whose reports were read, so an entry is never called gone for a report that is absent.
 * `existingWorkspaces`, when given, makes an entry for a workspace that is no longer there stale,
 * and `testFileExists` likewise one whose test file is gone, whether or not a report was read.
 */
export function judgeDurations(
  measured: readonly MeasuredTest[],
  allowlist: readonly string[],
  coveredWorkspaces: ReadonlySet<string>,
  existingWorkspaces?: ReadonlySet<string>,
  testFileExists?: (workspace: string, file: string) => boolean,
): DurationFindings {
  const allowed = new Set(allowlist);
  const byKey = new Map(measured.map((test) => [test.key, test.milliseconds]));
  const overBudget = measured
    .filter((test) => test.milliseconds > BUDGET_MILLISECONDS && !allowed.has(test.key))
    .toSorted((left, right) => right.milliseconds - left.milliseconds);
  const stale: DurationFindings['stale'] = [];
  for (const key of allowlist) {
    const workspace = key.split(' :: ')[0]!;
    // A workspace that was deleted or renamed can never report again, so its entries are stale.
    // One that exists but produced no report is left alone: its tests were not measured.
    if (existingWorkspaces !== undefined && !existingWorkspaces.has(workspace)) {
      stale.push({ key, reason: 'its workspace no longer exists' });
      continue;
    }
    // Likewise a deleted or renamed test file, which a workspace without a report would hide.
    const file = key.split(' :: ')[1]!;
    if (testFileExists !== undefined && !testFileExists(workspace, file)) {
      stale.push({ key, reason: 'its test file no longer exists' });
      continue;
    }
    if (!coveredWorkspaces.has(workspace)) continue;
    const milliseconds = byKey.get(key);
    if (milliseconds === undefined) {
      stale.push({ key, reason: 'no such test in the fast lane any more' });
    } else if (milliseconds < STALE_FLOOR_MILLISECONDS) {
      stale.push({
        key,
        reason: `took ${Math.round(milliseconds)} ms, under the ${STALE_FLOOR_MILLISECONDS} ms floor`,
      });
    }
  }
  return { overBudget, stale };
}

function walkWorkspaces(): string[] {
  const workspaces: string[] = [];
  for (const group of WORKSPACE_DIRECTORIES) {
    const groupPath = join(root, group);
    if (!existsSync(groupPath)) continue;
    for (const entry of readdirSync(groupPath, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(groupPath, entry.name, 'package.json'))) {
        const workspace = `${group}/${entry.name}`;
        if (!ROOT_LANE_WORKSPACES.includes(workspace)) workspaces.push(workspace);
      }
    }
  }
  return ['.', ...workspaces];
}

/**
 * Files under one workspace whose names end in `suffix`. The root workspace excludes the nested
 * workspaces, which own theirs.
 */
function laneTestFiles(
  directory: string,
  suffix: string,
  skipped: ReadonlySet<string> = SKIPPED_DIRECTORIES,
  found: string[] = [],
): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || skipped.has(entry.name)) continue;
      laneTestFiles(join(directory, entry.name), suffix, SKIPPED_DIRECTORIES, found);
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      found.push(join(directory, entry.name));
    }
  }
  return found;
}

/** The file patterns a `test:self:slow` script names: its words ending in `suffix`. */
function laneFilePatterns(script: string, suffix: string): string[] {
  return script
    .split(/\s+/)
    .map((word) => word.replace(/^['"]|['"]$/g, '').replace(/^\.\//, ''))
    .filter((word) => word.endsWith(suffix));
}

/**
 * The lane-wiring problems of one workspace's manifest. `rootSlowFiles` are the root workspace's
 * slow files relative to the repository root; each must be matched by a `test:self:slow` pattern.
 */
export function laneProblems(
  workspace: string,
  scripts: Readonly<Record<string, string>>,
  hasSlowFiles: boolean,
  rootSlowFiles: readonly string[] = [],
  integrationFiles: readonly string[] = [],
): string[] {
  const problems: string[] = [];
  // The root workspace's `test` is a turbo fan-out; its own suites run through `test:self`, and
  // its slow lane is `test:self:slow` (`test:slow` is the fan-out that runs every lane).
  const isRoot = workspace === '.';
  const test = (isRoot && hasSlowFiles ? scripts['test:self'] : scripts['test']) ?? '';
  const slowScript = isRoot ? 'test:self:slow' : 'test:slow';
  // The root workspace's `test` is a turbo fan-out; its own suites run through `test:self`.
  if (workspace !== '.' && test !== '' && !WRAPPER_NAMES.some((name) => test.includes(name))) {
    problems.push(
      `${workspace}: its test script does not run through scripts/bun-test-junit.ts (or the playground runner), so the duration check cannot see its tests`,
    );
  }
  // `run-tests.ts` is the playground runner, which splits the lanes by file name itself.
  const ignoresSlowFiles = (script: string): boolean =>
    script.includes(RUNNER_NAME) ||
    (script.includes('--path-ignore-patterns') && script.includes(SLOW_LANE_SUFFIX));
  problems.push(...integrationLaneProblems(workspace, test, scripts, slowScript, integrationFiles));
  if (!hasSlowFiles) return problems;
  if ((isRoot || test !== '') && !ignoresSlowFiles(test)) {
    problems.push(
      `${workspace}: has ${SLOW_LANE_SUFFIX} files but its test script does not ignore them with --path-ignore-patterns`,
    );
  }
  if (scripts[slowScript] === undefined) {
    problems.push(
      `${workspace}: has ${SLOW_LANE_SUFFIX} files but defines no ${slowScript} script`,
    );
  } else if (isRoot) {
    const patterns = laneFilePatterns(scripts[slowScript], SLOW_LANE_SUFFIX);
    for (const file of rootSlowFiles) {
      if (!patterns.some((pattern) => new Bun.Glob(pattern).match(file))) {
        problems.push(
          `${workspace}: ${file} is a ${SLOW_LANE_SUFFIX} file that ${slowScript} does not run, so no lane would; list its directory in ${slowScript}`,
        );
      }
    }
  }
  const coverage = scripts['test:coverage'] ?? '';
  const runsBunTest =
    coverage.includes('bun test') ||
    coverage.includes('bun-test.ts') ||
    WRAPPER_NAMES.some((name) => coverage.includes(name));
  if (runsBunTest && !ignoresSlowFiles(coverage)) {
    problems.push(
      `${workspace}: test:coverage runs ${SLOW_LANE_SUFFIX} files in its parallel phase; ignore them there too with --path-ignore-patterns`,
    );
  }
  return problems;
}

/**
 * The wiring problems of a workspace's `*.integration.test.ts` files, given relative to the
 * workspace (the repository root for the root workspace). Like slow files, they stay out of `test`
 * and run in the serial slow lane, which `bun run check` never runs. Unlike slow files they stay in
 * `test:coverage`, the on-demand coverage report, so it counts what they exercise.
 */
export function integrationLaneProblems(
  workspace: string,
  test: string,
  scripts: Readonly<Record<string, string>>,
  slowScript: string,
  integrationFiles: readonly string[],
): string[] {
  if (integrationFiles.length === 0) return [];
  const problems: string[] = [];
  const suffix = INTEGRATION_LANE_SUFFIX;
  // A workspace whose every test is an integration test has no `test` script to keep them out of;
  // the root always needs its `test:self`.
  if (
    (workspace === '.' || test !== '') &&
    !test.includes(RUNNER_NAME) &&
    !(test.includes('--path-ignore-patterns') && test.includes(suffix))
  ) {
    problems.push(
      `${workspace}: has ${suffix} files but its test script does not ignore them with --path-ignore-patterns`,
    );
  }
  const lane = scripts[slowScript];
  if (lane === undefined) {
    problems.push(`${workspace}: has ${suffix} files but defines no ${slowScript} script`);
  } else if (workspace === '.') {
    const patterns = laneFilePatterns(lane, suffix);
    for (const file of integrationFiles) {
      if (!patterns.some((pattern) => new Bun.Glob(pattern).match(file))) {
        problems.push(
          `${workspace}: ${file} is a ${suffix} file that ${slowScript} does not run, so no lane would; list its directory in ${slowScript}`,
        );
      }
    }
  } else if (!lane.includes(RUNNER_NAME) && !lane.includes(suffix)) {
    problems.push(
      `${workspace}: ${slowScript} does not run its ${suffix} files; name ${suffix} in it`,
    );
  }
  return problems;
}

/** The tests of one workspace's fast-lane reports that are over budget and not allowlisted. */
export function budgetFailures(
  workspace: string,
  reportXmls: readonly string[],
  allowlist: readonly string[],
): string[] {
  const measured = reportXmls.flatMap((xml) => parseJunit(workspace, xml));
  return judgeDurations(measured, allowlist, new Set()).overBudget.map(
    (test) => `over budget: ${Math.round(test.milliseconds)} ms — ${test.key}`,
  );
}

interface Collected {
  measured: MeasuredTest[];
  coveredWorkspaces: Set<string>;
  existingWorkspaces: Set<string>;
  problems: string[];
}

/**
 * The lane wiring problems of every workspace: slow or integration test files that no lane runs,
 * or a `test` that bypasses the wrapper. They do not depend on a measurement, so the root
 * self-tests assert this list is empty (`scripts/check-test-durations.test.ts`), which keeps the
 * guard in `bun run validate` although the duration check itself runs only in `release:check`.
 */
export function laneWiringProblems(): string[] {
  const problems: string[] = [];
  for (const workspace of walkWorkspaces()) {
    const directory = workspace === '.' ? root : join(root, workspace);
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const skipped =
      workspace === '.'
        ? new Set([...SKIPPED_DIRECTORIES, ...WORKSPACE_DIRECTORIES])
        : SKIPPED_DIRECTORIES;
    const rootLaneFiles = (suffix: string) =>
      workspace === '.'
        ? ROOT_LANE_WORKSPACES.flatMap((owned) =>
            laneTestFiles(join(root, owned), suffix, SKIPPED_DIRECTORIES),
          )
        : [];
    const slowFiles = [
      ...laneTestFiles(directory, SLOW_LANE_SUFFIX, skipped),
      ...rootLaneFiles(SLOW_LANE_SUFFIX),
    ];
    const integrationFiles = [
      ...laneTestFiles(directory, INTEGRATION_LANE_SUFFIX, skipped),
      ...rootLaneFiles(INTEGRATION_LANE_SUFFIX),
    ];
    problems.push(
      ...laneProblems(
        workspace,
        manifest.scripts ?? {},
        slowFiles.length > 0,
        slowFiles.map((file) => relative(directory, file)),
        integrationFiles.map((file) => relative(directory, file)),
      ),
    );
  }
  return problems;
}

function collect(): Collected {
  const collected: Collected = {
    measured: [],
    coveredWorkspaces: new Set(),
    existingWorkspaces: new Set(),
    problems: laneWiringProblems(),
  };
  for (const workspace of walkWorkspaces()) {
    collected.existingWorkspaces.add(workspace);
    const directory = workspace === '.' ? root : join(root, workspace);
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const scripts = manifest.scripts ?? {};

    const wrapped = Object.values(scripts).some((script) =>
      WRAPPER_NAMES.some((name) => script.includes(name)),
    );
    const reportDirectory = join(directory, 'test-output', 'junit');
    const reports = existsSync(reportDirectory)
      ? readdirSync(reportDirectory).filter((name) => name.endsWith('.xml'))
      : [];
    if (wrapped && reports.length === 0) {
      collected.problems.push(
        `${workspace}: its test script writes a JUnit report but test-output/junit has none; run bun run test first`,
      );
    }
    for (const report of reports) {
      collected.coveredWorkspaces.add(workspace);
      const xml = readFileSync(join(reportDirectory, report), 'utf8');
      collected.measured.push(...parseJunit(workspace, xml));
    }
  }
  return collected;
}

export function readAllowlist(): string[] {
  if (!existsSync(ALLOWLIST_PATH)) return [];
  const parsed = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8')) as { entries: string[] };
  return parsed.entries;
}

function writeAllowlist(entries: readonly string[]): void {
  const document = {
    description:
      'Fast-lane tests allowed to exceed the per-test budget in scripts/check-test-durations.ts. The list can only shrink: --shrink drops stale entries, --seed refuses to run once this file has entries.',
    budgetMilliseconds: BUDGET_MILLISECONDS,
    entries: [...entries].toSorted(),
  };
  writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(document, null, 2)}\n`);
}

/** Seed headroom: entries at three quarters of the budget absorb the load swing between runs. */
export const SEED_FLOOR_MILLISECONDS = BUDGET_MILLISECONDS * 0.75;

/**
 * Decide the exit code: any finding fails, whether a wiring problem (a workspace bypassing the
 * wrapper, slow files without their lane), an over-budget test, or a stale allowlist entry.
 */
export function verdict(
  wiringProblems: readonly string[],
  overBudget: readonly string[],
  stale: readonly string[],
): { exitCode: number; lines: string[] } {
  const lines = [...wiringProblems, ...overBudget, ...stale];
  return { exitCode: lines.length > 0 ? 1 : 0, lines };
}

function main(): number {
  const mode = Bun.argv[2];
  const collected = collect();
  const allowlist = readAllowlist();

  if (mode === '--seed') {
    if (allowlist.length > 0) {
      process.stderr.write(
        'check-test-durations — the allowlist already has entries; not seeding.\n',
      );
      return 1;
    }
    const seeded = collected.measured
      .filter((test) => test.milliseconds >= SEED_FLOOR_MILLISECONDS)
      .map((test) => test.key);
    writeAllowlist(seeded);
    process.stdout.write(`check-test-durations — seeded ${seeded.length} entries.\n`);
    return 0;
  }

  const findings = judgeDurations(
    collected.measured,
    allowlist,
    collected.coveredWorkspaces,
    collected.existingWorkspaces,
    (workspace, file) => existsSync(join(root, workspace, file)),
  );

  if (mode === '--shrink') {
    const staleKeys = new Set(findings.stale.map(({ key }) => key));
    writeAllowlist(allowlist.filter((key) => !staleKeys.has(key)));
    process.stdout.write(`check-test-durations — dropped ${staleKeys.size} stale entries.\n`);
    return 0;
  }

  const overBudget = findings.overBudget.map(
    (test) => `over budget: ${Math.round(test.milliseconds)} ms — ${test.key}`,
  );
  const stale = findings.stale.map(
    (entry) => `stale allowlist entry (${entry.reason}): ${entry.key}`,
  );
  const outcome = verdict(collected.problems, overBudget, stale);
  if (outcome.lines.length === 0) {
    process.stdout.write(
      `check-test-durations — OK (no fast-lane test over ${BUDGET_MILLISECONDS} ms outside the allowlist of ${allowlist.length}).\n`,
    );
    return 0;
  }
  process.stderr.write(
    `check-test-durations — the fast lane has tests over ${BUDGET_MILLISECONDS} ms, or the allowlist is stale.\n` +
      `Make the test fast (drop redundant spawns, bundles, history), or move a test that is slow by\n` +
      `nature to a ${SLOW_LANE_SUFFIX} file run by the workspace's test:slow. Never raise the budget or a timeout.\n` +
      `Remove stale entries with: bun scripts/check-test-durations.ts --shrink\n\n`,
  );
  for (const line of outcome.lines) process.stderr.write(`  ${line}\n`);
  return outcome.exitCode;
}

if (import.meta.main) process.exitCode = main();
