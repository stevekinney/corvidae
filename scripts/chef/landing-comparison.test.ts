import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { decodeCaptureScope } from './comparison-capture-scope.ts';
import { comparisonDigest, designVerdictPath } from './design-verdict.ts';
import {
  carriedComparisonProblem,
  carryEquivalence,
  carryReceiptSuffix,
  classifyCaptureInput,
  recordCarry,
  reviewWitnessProblem,
  type CaptureInputClass,
} from './landing-comparison.ts';
import type { Runner, RunnerResult } from './process-runner.ts';

const scratch = mkdtempSync(join(tmpdir(), 'chef-landing-comparison-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// The head of the archived COR-2023 comparison (run 46620687203) and its baseline.
const approved = '9abe1675860b7394c3bac6b85c02bb4f5ded51cd';
const baseline = '8ee5982d2ed8f3ea1929132ff4f421021c8d1775';
const successor = '5'.repeat(40);

const reply = (stdout = '', code = 0): RunnerResult => ({ code, stdout, stderr: '' });
const names = (paths: readonly string[]) => reply(paths.map((path) => `${path}\0`).join(''));

/** A runner that answers the equivalence reads: ancestry and the paths between the commits. */
function runnerBetween(paths: readonly string[], ancestor = true): Runner {
  return (command) => {
    const text = command.slice(1).join(' ');
    if (text === `merge-base --is-ancestor ${approved} ${successor}`)
      return reply('', ancestor ? 0 : 1);
    if (text === `diff --name-only -z --no-renames ${approved} ${successor}`) return names(paths);
    return reply('', 1);
  };
}

describe('classifyCaptureInput', () => {
  test.each<[string, CaptureInputClass]>([
    ['applications/interborough/src/application/view-states-walk.test.ts', 'unit-test'],
    ['applications/interborough/src/routes/agent-editor/agent-editor-page.test.ts', 'unit-test'],
    ['components/button/src/components/button/button.test.ts', 'unit-test'],
    ['applications/interborough/src/application/views.ts', 'runtime-source'],
    [
      'applications/interborough/src/routes/agent-editor/agent-editor-page.svelte',
      'runtime-source',
    ],
    // A test helper is imported by tests and may reach a capture: it never counts as a unit test.
    [
      'applications/interborough/src/routes/agent-editor/agent-editor-model-support.test-support.ts',
      'runtime-source',
    ],
    ['applications/interborough/tests/e2e/agent-editor.spec.ts', 'capture-spec'],
    ['applications/interborough/tests/panels/pending-review.spec.ts', 'capture-spec'],
    ['applications/interborough/tests/e2e/agent-support.ts', 'playwright-setup'],
    ['applications/interborough/playwright.config.ts', 'playwright-setup'],
    ['applications/interborough/fixtures/sample-now.ts', 'fixture'],
    ['components/button/src/components/button/button-fixtures.ts', 'fixture'],
    ['applications/interborough/tsconfig.json', 'build-config'],
    ['applications/interborough/svelte.config.ts', 'build-config'],
    ['turbo.json', 'build-config'],
    ['.github/workflows/main.yml', 'build-config'],
    ['bun.lock', 'lockfile'],
    ['applications/interborough/package.json', 'lockfile'],
    ['scripts/chef/landing-comparison.ts', 'verifier-policy'],
    // A verifier's own test is verifier policy too, not a unit test of the product.
    ['scripts/chef/landing-comparison.test.ts', 'verifier-policy'],
    ['applications/interborough/scripts/design-review-capture.ts', 'verifier-policy'],
    ['.github/workflows/design-review-compare.yml', 'verifier-policy'],
    ['documentation/repository/guards.md', 'unclassified'],
    ['assets/logo.png', 'unclassified'],
  ])('%s is %s', (path, expected) => {
    expect(classifyCaptureInput(path)).toBe(expected);
  });
});

// A changed `components/` interface path is witnessed by a capture witness, by a fixture witness
// bound to the verified fixture report, or by both (owner decision, 2026-12-16, COR-3158). The
// end-to-end cases are in `landing-evidence.integration.test.ts`; these hold the receipt rule.
describe('reviewWitnessProblem', () => {
  const component = 'components/button/src/components/button/button.svelte';
  const other = 'components/data-grid/src/components/data-grid/_internal/column-model.svelte.ts';
  const application = 'applications/interborough/src/routes/schedules/page.svelte';
  const capture = ['applications/interborough/tests/e2e/schedules.spec.ts'];
  const problem = 'must name witnesses for every unresolved interface path';
  const paths = (...review: string[]) => ({
    review: new Set(review),
    fixtureCapable: new Set(review.filter((path) => path.startsWith('components/'))),
  });

  test('accepts a component path witnessed by the fixture review alone', () => {
    expect(
      reviewWitnessProblem(
        { witnesses: {}, fixtureWitnesses: { [component]: ['button'] } },
        paths(component),
      ),
    ).toBeUndefined();
  });

  test('accepts a component path witnessed by a capture alone, or by both', () => {
    expect(
      reviewWitnessProblem({ witnesses: { [component]: capture } }, paths(component)),
    ).toBeUndefined();
    expect(
      reviewWitnessProblem(
        { witnesses: { [component]: capture }, fixtureWitnesses: { [component]: ['button'] } },
        paths(component),
      ),
    ).toBeUndefined();
    // Each path takes either witness on its own.
    expect(
      reviewWitnessProblem(
        { witnesses: { [component]: capture }, fixtureWitnesses: { [other]: ['data-grid'] } },
        paths(component, other),
      ),
    ).toBeUndefined();
  });

  test('refuses a component path that neither witness names', () => {
    expect(reviewWitnessProblem({ witnesses: {} }, paths(component))).toContain(problem);
    expect(
      reviewWitnessProblem({ witnesses: {}, fixtureWitnesses: {} }, paths(component)),
    ).toContain(problem);
    // Naming one path leaves the other unwitnessed.
    expect(
      reviewWitnessProblem(
        { witnesses: {}, fixtureWitnesses: { [component]: ['button'] } },
        paths(component, other),
      ),
    ).toContain(problem);
  });

  test('still requires a capture witness for an Interborough application path', () => {
    // A fixture witness never stands in for a capture of the application.
    expect(
      reviewWitnessProblem(
        { witnesses: {}, fixtureWitnesses: { [application]: ['button'] } },
        { review: new Set([application]), fixtureCapable: new Set() },
      ),
    ).toContain(problem);
    expect(
      reviewWitnessProblem({ witnesses: { [application]: capture } }, paths(application)),
    ).toBeUndefined();
  });

  test('refuses a capture witness for a path the review does not owe one', () => {
    expect(reviewWitnessProblem({ witnesses: { [other]: capture } }, paths(component))).toContain(
      problem,
    );
  });
});

describe('carryEquivalence', () => {
  const walk = 'applications/interborough/src/application/view-states-walk.test.ts';

  test('accepts a successor that only edits unit tests', () => {
    expect(carryEquivalence(runnerBetween([walk]), scratch, approved, successor)).toEqual({
      checked: [{ path: walk, class: 'unit-test' }],
    });
    // A successor with the same tree has the same inputs.
    expect(carryEquivalence(runnerBetween([]), scratch, approved, successor)).toEqual({
      checked: [],
    });
  });

  test.each<[CaptureInputClass, string]>([
    [
      'runtime-source',
      'applications/interborough/src/routes/agent-editor/agent-editor-page.svelte',
    ],
    ['capture-spec', 'applications/interborough/tests/e2e/agent-editor.spec.ts'],
    ['fixture', 'applications/interborough/fixtures/sample-now.ts'],
    ['build-config', 'applications/interborough/svelte.config.ts'],
    ['playwright-setup', 'applications/interborough/playwright.config.ts'],
    ['lockfile', 'bun.lock'],
    ['verifier-policy', 'scripts/chef/landing-comparison.ts'],
    ['unclassified', 'documentation/repository/guards.md'],
  ])('refuses a successor that changes %s', (inputClass, path) => {
    const result = carryEquivalence(runnerBetween([walk, path]), scratch, approved, successor);
    expect(result.problem).toContain(`${path} (${inputClass})`);
    expect(result.problem).toContain('new captures');
    // The unit test beside it is not what refused it.
    expect(result.problem).not.toContain(`${walk} (`);
  });

  test('refuses a successor that does not descend from the approved head, and an unreadable diff', () => {
    expect(
      carryEquivalence(runnerBetween([walk], false), scratch, approved, successor).problem,
    ).toContain('does not descend');
    expect(carryEquivalence(() => reply('', 128), scratch, approved, successor).problem).toContain(
      'does not descend',
    );
    const unreadable: Runner = (command) =>
      command[1] === 'merge-base' ? reply() : reply('', 128);
    expect(carryEquivalence(unreadable, scratch, approved, successor).problem).toContain(
      'could not be read',
    );
  });
});

describe('the archived COR-2023 comparison (run 46620687203)', () => {
  const fixtures = join(import.meta.dirname, 'fixtures', 'archived-comparison-46620687203');
  const scopeBytes = readFileSync(join(fixtures, 'scope.json'));
  const reportBytes = readFileSync(join(fixtures, 'diff-report.json'));
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  test('the hosted receipts are the bytes the workflow published, and still decode', () => {
    expect(sha256(scopeBytes)).toBe(
      '370fd80473b74e493029e4411bc283c3c03cc5dbb3fa6a71c80ace1ad048f38c',
    );
    expect(sha256(reportBytes)).toBe(
      '824433d49007fa5564440be3fb308b0639e58fef92c96ff0a30c4b0014df0dad',
    );
    const scope = decodeCaptureScope(scopeBytes, baseline, approved, comparisonDigest(reportBytes));
    expect(scope.afterSha).toBe(approved);
    expect(scope.renders.after.every((render) => render.sha === approved)).toBe(true);
  });

  test('its test-only correction is carried, and each input class of its own change is not', () => {
    const scope = JSON.parse(scopeBytes.toString('utf8')) as { changedInterfacePaths: string[] };
    // The change was reviewed with these paths; some are tests and some feed the capture.
    const classes = Object.fromEntries(
      scope.changedInterfacePaths.map((path) => [path, classifyCaptureInput(path)]),
    );
    expect(classes['applications/interborough/src/app/views.ts']).toBe('runtime-source');
    expect(classes['applications/interborough/src/app/view-frame.test.ts']).toBe('unit-test');
    const correction = 'applications/interborough/src/app/view-states-walk.test.ts';
    expect(
      carryEquivalence(runnerBetween([correction]), scratch, approved, successor).problem,
    ).toBeUndefined();
    for (const [path, inputClass] of Object.entries(classes)) {
      if (inputClass === 'unit-test') continue;
      expect(
        carryEquivalence(runnerBetween([correction, path]), scratch, approved, successor).problem,
      ).toContain(`${path} (${inputClass})`);
    }
  });
});

describe('the carry receipt', () => {
  const walk = 'applications/interborough/src/application/view-states-walk.test.ts';
  const prefix = (state: string, head: string) =>
    designVerdictPath(state, head).replace(/\.verdicts$/, '');

  /** A state directory holding the approved head's recorded comparison and verdicts. */
  function approvedState() {
    const state = mkdtempSync(join(scratch, 'state-'));
    mkdirSync(dirname(designVerdictPath(state, approved)), { recursive: true });
    writeFileSync(`${prefix(state, approved)}.comparison.json`, '{"head":"approved"}\n');
    writeFileSync(`${prefix(state, approved)}.verdicts`, 'row | matches |\n');
    return state;
  }
  const context = (state: string, runner: Runner) => ({
    successor,
    worktree: scratch,
    runner,
    pathPrefix: (head: string) => prefix(state, head),
    read: (path: string) => (existsSync(path) ? readFileSync(path) : undefined),
  });
  const receiptPath = (state: string) => `${prefix(state, successor)}.${carryReceiptSuffix}`;

  test('names both commits, what was checked and who approved, and writes nothing else', () => {
    const state = approvedState();
    const before = readFileSync(`${prefix(state, approved)}.comparison.json`);
    const recorded = recordCarry({
      approved,
      successor,
      approvedBy: 'design-reviewer',
      stateDirectory: state,
      worktree: scratch,
      runner: runnerBetween([walk]),
    });
    expect(recorded.code).toBe(0);
    const receipt = JSON.parse(readFileSync(receiptPath(state), 'utf8'));
    expect(receipt).toEqual({
      schema: 1,
      approvedHead: approved,
      successorHead: successor,
      equivalence: 'unit-tests-only',
      checked: [{ path: walk, class: 'unit-test' }],
      approvedBy: 'design-reviewer',
      comparisonDigest: comparisonDigest(before),
      verdictsDigest: comparisonDigest(Buffer.from('row | matches |\n')),
    });
    // The approved evidence is untouched and no file names the successor but the receipt.
    expect(readFileSync(`${prefix(state, approved)}.comparison.json`)).toEqual(before);
    expect(existsSync(`${prefix(state, successor)}.comparison.json`)).toBe(false);
    expect(
      carriedComparisonProblem(
        readFileSync(receiptPath(state), 'utf8'),
        context(state, runnerBetween([walk])),
      ),
    ).toEqual({ approvedHead: approved });
    // A receipt is written once: a second approval cannot replace the first.
    expect(
      recordCarry({
        approved,
        successor,
        approvedBy: 'someone else',
        stateDirectory: state,
        worktree: scratch,
        runner: runnerBetween([walk]),
      }).code,
    ).toBe(1);
  });

  test('is refused for an approved head with no recorded evidence or a blank approver', () => {
    const empty = mkdtempSync(join(scratch, 'state-'));
    const refused = recordCarry({
      approved,
      successor,
      approvedBy: 'design-reviewer',
      stateDirectory: empty,
      worktree: scratch,
      runner: runnerBetween([walk]),
    });
    expect(refused.code).toBe(1);
    expect(existsSync(receiptPath(empty))).toBe(false);
    const state = approvedState();
    expect(
      recordCarry({
        approved,
        successor,
        approvedBy: '  ',
        stateDirectory: state,
        worktree: scratch,
        runner: runnerBetween([walk]),
      }).code,
    ).toBe(1);
  });

  test('fails verification when the commits, the diff or the approved bytes do not match', () => {
    const state = approvedState();
    recordCarry({
      approved,
      successor,
      approvedBy: 'design-reviewer',
      stateDirectory: state,
      worktree: scratch,
      runner: runnerBetween([walk]),
    });
    const text = readFileSync(receiptPath(state), 'utf8');
    const check = (receipt: string, paths: readonly string[] = [walk]) =>
      carriedComparisonProblem(receipt, context(state, runnerBetween(paths)));
    expect(check('{')).toEqual({ problem: 'invalid design comparison carry receipt' });
    expect(
      check(text.replace('"approvedBy": "design-reviewer"', '"approvedBy": ""')),
    ).toMatchObject({
      problem: expect.stringContaining('approvedBy'),
    });
    expect(check(text.replace(successor, 'a'.repeat(40)))).toMatchObject({
      problem: expect.stringContaining('another successor'),
    });
    // The receipt claims one unit test, but the commits differ by another path.
    expect(
      check(text, [walk, 'applications/interborough/src/application/other.test.ts']),
    ).toMatchObject({
      problem: expect.stringContaining('does not match the commits'),
    });
    expect(check(text, ['applications/interborough/src/application/views.ts'])).toMatchObject({
      problem: expect.stringContaining('(runtime-source)'),
    });
    writeFileSync(`${prefix(state, approved)}.comparison.json`, '{"head":"approved"} \n');
    expect(check(text)).toMatchObject({ problem: expect.stringContaining('approved comparison') });
    writeFileSync(`${prefix(state, approved)}.comparison.json`, '{"head":"approved"}\n');
    writeFileSync(`${prefix(state, approved)}.verdicts`, 'row | drifted | x\n');
    expect(check(text)).toMatchObject({ problem: expect.stringContaining('approved verdicts') });
  });
});
