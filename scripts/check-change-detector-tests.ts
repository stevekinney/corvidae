/**
 * Refuse a new test that reads a GitHub Actions workflow unless this guard records the invariant it
 * protects.
 *
 * A test that copies a workflow's text into literal expectations is a change detector: every
 * legitimate edit to the workflow fails it, and it proves only that two copies agree, which a
 * reader of the YAML diff already sees. Dozens of such tests had to be edited by hand whenever a
 * workflow changed (moving Interborough's end-to-end suite to seven shards edited two of them), so
 * they were removed, and AGENTS.md rules that a test must catch a defect a reader of the diff would
 * miss. A workflow test earns its place by checking something that holds across every job (action
 * pins, credential isolation), by comparing the workflow with a second source (`bun.lock`, a code
 * constant, another workflow), or by running the workflow's own shell.
 *
 * The guard is syntactic and file-local. It reports each `*.test.ts` or `*.spec.ts` whose source
 * builds a path into `.github/workflows` inside a `join`, `resolve`, `URL`, `readFileSync`,
 * `readFile` or `Bun.file` call, unless `JUSTIFIED_WORKFLOW_TESTS` names the file with the invariant
 * it protects. An entry whose file no longer reads a workflow is reported too, so the list only
 * shrinks as tests go. A workflow path used as plain data (a changed-file list, a `workflow_ref`
 * fixture) is not a read and is not reported. Blind spot: a test that reads a workflow through a
 * helper defined in another module is not seen. Runs from `lint:guards`.
 */

import { join } from 'node:path';

const root = join(import.meta.dir, '..');

const TEST_FILE = /\.(?:test|spec)\.ts$/u;
/** This guard's own tests hold workflow reads as fixture strings. */
const OWN_TEST = 'scripts/check-change-detector-tests.test.ts';
const WORKFLOW_READ =
  /\b(?:join|resolve|URL|readFileSync|readFile|file)\(\s*[^)]*?\.github(?:\/|['"`]\s*,\s*['"`])workflows\b/su;

/** The workflow tests that stay, each with the invariant a reader of a workflow diff could miss. */
export const JUSTIFIED_WORKFLOW_TESTS: Readonly<Record<string, string>> = {
  'applications/interborough/scripts/design-review-compare-workflow.test.ts':
    'runs the workflow’s own inline scripts, and every action is pinned to a full commit SHA',
  'applications/interborough/scripts/design-review-shards.test.ts':
    'the workflow’s shard list matches the planner’s SHARD_COUNT',
  'applications/interborough/scripts/package-release.integration.test.ts':
    'runs the release jobs’ own shell, and the package, publish and verify jobs agree on one artifact',
  'components/examples/browser/fixture-support/scripts/browser-suites-workflow.test.ts':
    'the Playwright image matches bun.lock, checkout is verified before launch, and no producer task sees a CI token',
  'components/examples/browser/fixture-support/scripts/visual-diff-workflow.test.ts':
    'both comparison arms match the reusable renderer input contract, the prerequisite gate reads both results, every action is pinned and only scheduled main calls the full render',
  'components/examples/browser/fixture-support/scripts/visual-render-workflow.test.ts':
    'read-only permissions, full-SHA pins, and credential-free renderer checkouts',
  'scripts/chef/candidate-preflight.integration.test.ts':
    'runs the preflight step and proves the workflow command paths are stripped',
  'scripts/chef/ci-evidence-workflow.test.ts':
    'affected work is selected from the first parent, and only a produced receipt is uploaded',
  'scripts/chef/ci-replay-staging.integration.test.ts':
    'runs each workflow’s replay staging shell against its allowlist and symlinks',
  'scripts/chef/ci-replay.test.ts':
    'every covered job finalizes and uploads before it saves, with the replay token from github.token',
  'scripts/chef/delivery-request.integration.test.ts':
    'main.yml names the evidence job the delivery binding uses, compared with the EVIDENCE_JOB constant (a second source); the file also keeps literal checks of three input keys and the run-name format, which are copies of workflow text and a known weakness',
  'scripts/chef/discretionary-ci-decision.test.ts':
    'every verification job refuses a moved revision before it starts',
  'scripts/chef/targeted-run.test.ts':
    'the dispatch command names every input targeted-checks.yml declares, and no checkout trusts every directory',
  'scripts/chef/browser-fixtures-root-checks.test.ts':
    'the candidate preflight selects the same paths for the root lint and type-check as touchesRootTypecheck in focused-checks.ts',
  'scripts/ci-turbo-cache-workflow.test.ts':
    'every job that runs Turborepo restores before and saves after it, and no job deletes the cache',
  'scripts/workspace-lint-partition.integration.test.ts':
    'the matrix task union and hashes match Turbo’s full lint and typecheck plan, with heavy compilers isolated',
  'scripts/interborough-homebrew-release-workflow.test.ts':
    'release workflow order: chromium installs after the frozen-lockfile install and before test-installed-release, and the tested-source check precedes the archive digest check (keyed on step and command text, so a rename fails it)',
  'scripts/junit-artifact-paths.test.ts':
    'main.yml’s two JUnit upload path blocks equal the report patterns built from workspaceParentDirectories',
  'scripts/npm-library-release-smoke.integration.test.ts':
    'runs the release workflow’s own workerd-testing registry smoke against fixture installs: it loads a package whose root export imports bun:test and fails one missing an entry point',
  'scripts/npm-library-release-workflow.test.ts':
    'publishes only the artifact the isolated consumer tests passed, within GitHub’s 25-input limit, and installs Bun for every package whose registry smoke runs under Bun',
  'scripts/registry-smoke-specifier.test.ts':
    'the release workflow mentions the tested specifier script by path; a substring check, so it proves the path appears, not that a step runs it',
  'scripts/release-nightly-gate.test.ts':
    'every release runs the nightly gate as the step just before its irreversible one',
  'scripts/required-status-checks.test.ts':
    'the evidence job needs every other job, and the required checks agree with the opt-in policy',
  'scripts/sprite-lane.test.ts':
    'the Sprite lane runs the same commands main.yml does, built by the same functions',
};

/** Whether `source` builds a path into `.github/workflows` to read it. */
export function readsWorkflow(source: string): boolean {
  return WORKFLOW_READ.test(source);
}

/** Problems with the scanned test files against the justified list, one message each. */
export function changeDetectorProblems(
  sources: ReadonlyMap<string, string>,
  justified: Readonly<Record<string, string>> = JUSTIFIED_WORKFLOW_TESTS,
): string[] {
  const problems: string[] = [];
  for (const [file, source] of sources) {
    if (readsWorkflow(source) && !(file in justified))
      problems.push(
        `${file}: reads a workflow. A test that copies workflow text into literal expectations fails on every legitimate edit (AGENTS.md). Assert what holds across every job, compare the workflow with a second source, or run its shell, and record that invariant in JUSTIFIED_WORKFLOW_TESTS.`,
      );
  }
  for (const file of Object.keys(justified)) {
    const source = sources.get(file);
    if (source === undefined || !readsWorkflow(source))
      problems.push(
        `${file}: listed in JUSTIFIED_WORKFLOW_TESTS but no longer reads a workflow. Remove the entry.`,
      );
  }
  return problems;
}

function scannedFiles(): string[] {
  const listed = Bun.spawnSync(['git', 'ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
  });
  if (listed.exitCode !== 0) throw new Error('git ls-files failed');
  return listed.stdout
    .toString()
    .split('\n')
    .filter((file) => TEST_FILE.test(file) && file !== OWN_TEST);
}

async function main(): Promise<void> {
  const sources = new Map<string, string>();
  for (const file of scannedFiles()) {
    const handle = Bun.file(join(root, file));
    if (await handle.exists()) sources.set(file, await handle.text());
  }
  const problems = changeDetectorProblems(sources);
  for (const problem of problems)
    process.stderr.write(`check-change-detector-tests — ${problem}\n`);
  if (problems.length > 0) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`check-change-detector-tests — OK (${sources.size} test files).\n`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-change-detector-tests failed:', error);
    process.exitCode = 1;
  });
}
