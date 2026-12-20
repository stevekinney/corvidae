import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CiEvidenceWorkflowError,
  createCiEvidenceWorkflowReceipt,
  MAX_JUNIT_REPORT_BYTES,
  MAX_JUNIT_REPORTS,
  readJUnitArtifactReports,
  validateJUnitArtifacts,
  type CiEvidenceWorkflowEnvironment,
} from './ci-evidence-workflow.ts';

const sha = (character: string) => character.repeat(40);
const digest = (character: string) => character.repeat(64);
const scratch = join(process.cwd(), 'tmp/chef/p07-evidence');
mkdirSync(scratch, { recursive: true });
const fixtures: string[] = [];

function artifactFixture(): string {
  const directory = mkdtempSync(join(scratch, 'workflow-artifact-'));
  fixtures.push(directory);
  return directory;
}

function environment(
  overrides: Partial<CiEvidenceWorkflowEnvironment> = {},
): CiEvidenceWorkflowEnvironment {
  return {
    GITHUB_REPOSITORY: 'stevekinney/corvidae',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: '/event.json',
    GITHUB_WORKFLOW_REF: 'stevekinney/corvidae/.github/workflows/main.yml@refs/heads/candidate',
    GITHUB_WORKFLOW_SHA: sha('a'),
    GITHUB_RUN_ID: '17',
    GITHUB_RUN_ATTEMPT: '2',
    VERIFICATION_REQUEST: digest('d'),
    VERIFICATION_PLAN: digest('e'),
    VERIFICATION_BASE: sha('b'),
    CI_EVIDENCE_NEEDS: '{"root":{"result":"success"}}',
    CI_EVIDENCE_EXPECTED_JOBS: '["root"]',
    ...overrides,
  };
}

const git = (command: readonly string[]) => {
  if (command.join(' ') === 'git rev-parse HEAD') return { code: 0, stdout: `${sha('c')}\n` };
  if (command.join(' ') === 'git rev-parse HEAD^') return { code: 0, stdout: `${sha('b')}\n` };
  if (command.join(' ') === 'git rev-parse HEAD^1') return { code: 0, stdout: `${sha('b')}\n` };
  if (command.join(' ') === 'git rev-parse HEAD^2') return { code: 0, stdout: `${sha('d')}\n` };
  if (command.join(' ') === 'git rev-parse HEAD^{tree}')
    return { code: 0, stdout: `${sha('f')}\n` };
  throw new Error(`unexpected command: ${command.join(' ')}`);
};

describe('createCiEvidenceWorkflowReceipt', () => {
  test('records a manually dispatched run from trusted Actions identity and the checked tree', () => {
    expect(
      createCiEvidenceWorkflowReceipt({
        environment: environment(),
        eventPayload: {},
        git,
      }),
    ).toEqual({
      repository: 'stevekinney/corvidae',
      event: 'workflow_dispatch',
      workflowPath: '.github/workflows/main.yml',
      workflowRevision: sha('a'),
      requestKey: digest('d'),
      planDigest: digest('e'),
      base: sha('b'),
      candidate: sha('c'),
      checkedRevision: sha('c'),
      checkedTree: sha('f'),
      runId: 17,
      attempt: 2,
      jobs: { root: 'success' },
    });
  });

  test('records the tested merge parent when the pull request event base is stale', () => {
    const reports = artifactFixture();
    mkdirSync(join(reports, 'test-output', 'junit'), { recursive: true });
    writeFileSync(
      join(reports, 'test-output', 'junit', 'actual.xml'),
      '<testsuite file="scripts/chef/ci-evidence-workflow.test.ts"><testcase name="passes" file="scripts/chef/ci-evidence-workflow.test.ts" /></testsuite>',
    );
    const receipt = createCiEvidenceWorkflowReceipt({
      environment: environment({
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_WORKFLOW_REF:
          'stevekinney/corvidae/.github/workflows/pull-request.yml@refs/pull/17/merge',
        VERIFICATION_REQUEST: undefined,
        VERIFICATION_PLAN: undefined,
        VERIFICATION_BASE: undefined,
        CI_EVIDENCE_TEST_REPORT_DIRECTORY: reports,
      }),
      eventPayload: { pull_request: { base: { sha: sha('9') }, head: { sha: sha('d') } } },
      git,
    });
    expect(receipt).toMatchObject({
      event: 'pull_request',
      workflowPath: '.github/workflows/pull-request.yml',
      workflowRevision: sha('a'),
      base: sha('b'),
      candidate: sha('d'),
      checkedRevision: sha('c'),
      checkedTree: sha('f'),
    });
    expect(receipt.planDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.requestKey).toBe('');
    expect(receipt.testFiles).toEqual(['scripts/chef/ci-evidence-workflow.test.ts']);
  });

  test('refuses a merge checkout whose second parent differs from the pull request head', () => {
    expect(() =>
      createCiEvidenceWorkflowReceipt({
        environment: environment({ GITHUB_EVENT_NAME: 'pull_request' }),
        eventPayload: { pull_request: { head: { sha: sha('e') } } },
        git,
      }),
    ).toThrow('pull_request head differs from the checked merge parent');
  });

  test('keeps a passing skipped-only pull-request report non-adoptable', () => {
    const reports = artifactFixture();
    mkdirSync(join(reports, 'packages', 'one', 'test-output', 'junit'), { recursive: true });
    writeFileSync(
      join(reports, 'packages', 'one', 'test-output', 'junit', 'skipped.xml'),
      '<testsuite><testcase name="later" file="src/x.test.ts"><skipped /></testcase></testsuite>',
    );
    const receipt = createCiEvidenceWorkflowReceipt({
      environment: environment({
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_WORKFLOW_REF:
          'stevekinney/corvidae/.github/workflows/pull-request.yml@refs/pull/17/merge',
        VERIFICATION_REQUEST: undefined,
        VERIFICATION_PLAN: undefined,
        VERIFICATION_BASE: undefined,
        CI_EVIDENCE_TEST_REPORT_DIRECTORY: reports,
      }),
      eventPayload: { pull_request: { base: { sha: sha('b') }, head: { sha: sha('d') } } },
      git,
    });
    expect(receipt.testFiles).toBeUndefined();
  });

  describe('the curated fixture reports that verify-curated-build.ts writes (COR-2969)', () => {
    // The report names the file relative to the workspace it was written in.
    const reported = 'fixtures/curated-highlighter/artifacts.test.ts';
    const curated = `components/examples/browser/fixture-support/${reported}`;
    const receiptFor = (reports: string) =>
      createCiEvidenceWorkflowReceipt({
        environment: environment({
          GITHUB_EVENT_NAME: 'pull_request',
          GITHUB_WORKFLOW_REF:
            'stevekinney/corvidae/.github/workflows/pull-request.yml@refs/pull/17/merge',
          VERIFICATION_REQUEST: undefined,
          VERIFICATION_PLAN: undefined,
          VERIFICATION_BASE: undefined,
          CI_EVIDENCE_TEST_REPORT_DIRECTORY: reports,
        }),
        eventPayload: { pull_request: { base: { sha: sha('b') }, head: { sha: sha('d') } } },
        git,
      });
    const writeReports = (reports: string, body: (mode: string) => string) => {
      const directory = join(
        reports,
        'components',
        'examples',
        'browser',
        'fixture-support',
        'test-output',
        'junit',
      );
      mkdirSync(directory, { recursive: true });
      for (const mode of ['development', 'production'])
        writeFileSync(
          join(directory, `curated-highlighter-${mode}.xml`),
          `<testsuites><testsuite name="${reported}" file="${reported}">${body(mode)}</testsuite></testsuites>`,
        );
    };

    test('lists the test on its repository path once both builds passed', () => {
      const reports = artifactFixture();
      writeReports(
        reports,
        () => `<testcase name="the browser instantiates Oniguruma" file="${reported}" />`,
      );
      expect(receiptFor(reports).testFiles).toEqual([curated]);
    });

    test('does not list a test whose builds were skipped', () => {
      const reports = artifactFixture();
      writeReports(
        reports,
        () =>
          `<testcase name="the browser instantiates Oniguruma" file="${reported}"><skipped /></testcase>`,
      );
      expect(receiptFor(reports).testFiles).toBeUndefined();
    });

    test('refuses the receipt when a build failed', () => {
      const reports = artifactFixture();
      writeReports(
        reports,
        (mode) =>
          `<testcase name="the browser instantiates Oniguruma" file="${reported}">${mode === 'production' ? '<failure />' : ''}</testcase>`,
      );
      expect(() => receiptFor(reports)).toThrow(CiEvidenceWorkflowError);
    });
  });

  test('uses the push payload instead of manual dispatch values', () => {
    const receipt = createCiEvidenceWorkflowReceipt({
      environment: environment({
        GITHUB_EVENT_NAME: 'push',
        VERIFICATION_REQUEST: undefined,
        VERIFICATION_PLAN: undefined,
        VERIFICATION_BASE: undefined,
      }),
      eventPayload: { before: sha('b'), after: sha('c') },
      git,
    });
    expect(receipt).toMatchObject({ event: 'push', base: sha('b'), candidate: sha('c') });
    expect(receipt.planDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.requestKey).toBe('');
  });

  test('a scheduled run records the checked-out latest commit with checkout-derived identity', () => {
    const receipt = createCiEvidenceWorkflowReceipt({
      environment: environment({
        GITHUB_EVENT_NAME: 'schedule',
        VERIFICATION_REQUEST: undefined,
        VERIFICATION_PLAN: undefined,
        VERIFICATION_BASE: undefined,
      }),
      eventPayload: {},
      git,
    });
    expect(receipt).toMatchObject({
      event: 'schedule',
      base: sha('b'),
      candidate: sha('c'),
      checkedRevision: sha('c'),
    });
    expect(receipt.planDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.requestKey).toBe('');
  });

  test('records an unbound manual run with checkout-derived identity when no verification fields are supplied', () => {
    const receipt = createCiEvidenceWorkflowReceipt({
      environment: environment({
        VERIFICATION_REQUEST: '',
        VERIFICATION_PLAN: '',
        VERIFICATION_BASE: '',
      }),
      eventPayload: {},
      git,
    });
    expect(receipt).toMatchObject({
      event: 'workflow_dispatch',
      requestKey: '',
      base: sha('b'),
      candidate: sha('c'),
    });
    expect(receipt.planDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  test('rejects a manual receipt with a missing digest, malformed workflow reference, or skipped dependency', () => {
    for (const overrides of [
      { VERIFICATION_PLAN: '' },
      { GITHUB_WORKFLOW_REF: 'not-a-workflow-reference' },
      { CI_EVIDENCE_NEEDS: '{"root":{"result":"skipped"}}' },
    ]) {
      expect(() =>
        createCiEvidenceWorkflowReceipt({
          environment: environment(overrides),
          eventPayload: {},
          git,
        }),
      ).toThrow(CiEvidenceWorkflowError);
    }
  });

  test('rejects a needs inventory that omits an expected job', () => {
    expect(() =>
      createCiEvidenceWorkflowReceipt({
        environment: environment({ CI_EVIDENCE_EXPECTED_JOBS: '["root","tests"]' }),
        eventPayload: {},
        git,
      }),
    ).toThrow('expected prerequisite tests is missing');
  });

  test('aggregates run-scoped JUnit bundles on a later attempt without new uploads from every job', () => {
    const directory = artifactFixture();
    const names = [
      'cinder',
      'components',
      'packages',
      'applications, plugins, testing',
      'interborough host',
      'interborough ui 1',
      'interborough ui 2',
      'interborough ui 3',
      'interborough ui 4',
      'bureau',
      'weft',
    ];
    const jobs = [
      'junit-root',
      'junit-root-browser-fixtures',
      ...names.map((_, index) => `junit-tests-${index}`),
    ];
    for (const job of jobs) {
      const bundle = join(directory, job);
      mkdirSync(bundle);
      writeFileSync(join(bundle, 'fast.xml'), '<testsuite><testcase name="passes"/></testsuite>');
    }
    const receipt = createCiEvidenceWorkflowReceipt({
      environment: environment({ CI_EVIDENCE_ARTIFACT_DIRECTORY: directory }),
      eventPayload: {},
      git,
    });
    expect(receipt.attempt).toBe(2);
    expect(receipt.reports).toEqual(
      Object.fromEntries(jobs.map((job) => [job, { reports: 1, testCases: 1 }])),
    );
    expect(new Set(jobs).size).toBe(jobs.length);
    const lastReport = join(directory, jobs.at(-1)!, 'fast.xml');
    for (const content of [
      null,
      '<testsuite/>',
      '<testsuite><testcase name="fails"><failure/></testcase></testsuite>',
    ]) {
      if (content === null) rmSync(lastReport);
      else writeFileSync(lastReport, content);
      expect(() =>
        createCiEvidenceWorkflowReceipt({
          environment: environment({ CI_EVIDENCE_ARTIFACT_DIRECTORY: directory }),
          eventPayload: {},
          git,
        }),
      ).toThrow(CiEvidenceWorkflowError);
    }
  });

  test('rejects partially supplied manual verification identity fields', () => {
    expect(() =>
      createCiEvidenceWorkflowReceipt({
        environment: environment({ VERIFICATION_PLAN: '', VERIFICATION_BASE: '' }),
        eventPayload: {},
        git,
      }),
    ).toThrow('manual verification inputs must be all supplied or all empty');
  });

  test('rejects a pull request payload without exact head and base commit identities', () => {
    expect(() =>
      createCiEvidenceWorkflowReceipt({
        environment: environment({
          GITHUB_EVENT_NAME: 'pull_request',
          VERIFICATION_REQUEST: undefined,
          VERIFICATION_PLAN: undefined,
          VERIFICATION_BASE: undefined,
        }),
        eventPayload: { pull_request: { base: { sha: sha('b') }, head: {} } },
        git,
      }),
    ).toThrow('pull_request event payload has no valid head SHA');
  });
});

describe('CI evidence workflow producers', () => {
  const root = join(import.meta.dir, '..', '..');
  const main = readFileSync(join(root, '.github/workflows/main.yml'), 'utf8');
  const pullRequest = readFileSync(join(root, '.github/workflows/pull-request.yml'), 'utf8');

  test('a pull request runs the quick tier, then the whole root isolated lane and no other', () => {
    expect(pullRequest).not.toContain('PAUSE_AUTOMATIC_SLOW_TESTS');
    expect(pullRequest).not.toContain('uses: ./.github/workflows/browser-suites.yml');
    const tests = pullRequest.split('\n  tests:\n')[1]?.split('\n  evidence:\n')[0] ?? '';
    const affected = tests.indexOf('bun scripts/affected-tests.ts run --fast-only --base');
    expect(affected).toBeGreaterThanOrEqual(0);
    // Unfiltered and unselected: a narrowed run would skip the tests that read files.
    expect(tests.indexOf('ci-replay.ts run -- bunx turbo run test:self:slow\n')).toBeGreaterThan(
      affected,
    );
    expect(pullRequest).not.toContain('--isolated');
    expect(pullRequest).not.toMatch(/turbo run [^\n]*\btest:slow\b/);
  });

  test('selects affected work using the first parent of the tested merge checkout', () => {
    for (const [job, next, command] of [
      ['workspaces', 'tests', 'turbo run lint typecheck --affected'],
      ['tests', 'evidence', 'affected-tests.ts run --fast-only --base "$TURBO_SCM_BASE"'],
    ] as const) {
      const steps = pullRequest.split(`\n  ${job}:\n`)[1]?.split(`\n  ${next}:\n`)[0] ?? '';
      const checkout = steps.indexOf('uses: actions/checkout@');
      const pin = steps.indexOf('git rev-parse --verify HEAD^1');
      expect(checkout).toBeGreaterThanOrEqual(0);
      expect(pin).toBeGreaterThan(checkout);
      expect(steps.indexOf(command)).toBeGreaterThan(pin);
      expect(steps).toContain('TURBO_SCM_BASE=%s');
    }
    expect(pullRequest).not.toContain('TURBO_SCM_BASE: origin/');
  });

  // COR-2983: the root fixtures moved to a job of their own, which Main's evidence must still gate.
  test("a failed root browser fixture job refuses Main's receipt", () => {
    const evidence = (
      Bun.YAML.parse(main) as {
        jobs: {
          evidence: { needs: string[]; steps: { id?: string; env?: Record<string, string> }[] };
        };
      }
    ).jobs.evidence;
    const expectedJobs =
      evidence.steps.find((step) => step.id === 'receipt')?.env?.['CI_EVIDENCE_EXPECTED_JOBS'] ??
      '';
    expect(JSON.parse(expectedJobs)).toEqual(evidence.needs);
    expect(evidence.needs).toContain('root-browser-fixtures');
    const receipt = (result: string) =>
      createCiEvidenceWorkflowReceipt({
        environment: environment({
          CI_EVIDENCE_EXPECTED_JOBS: expectedJobs,
          CI_EVIDENCE_NEEDS: JSON.stringify(
            Object.fromEntries(
              evidence.needs.map((job) => [
                job,
                { result: job === 'root-browser-fixtures' ? result : 'success' },
              ]),
            ),
          ),
        }),
        eventPayload: {},
        git,
      });
    expect(receipt('success').jobs['root-browser-fixtures']).toBe('success');
    for (const result of ['failure', 'skipped', 'cancelled'])
      expect(() => receipt(result)).toThrow('root-browser-fixtures did not succeed');
  });

  test.each([
    ['main', main],
    ['pull request', pullRequest],
  ])('only uploads a produced evidence receipt in %s', (_, workflow) => {
    const evidence = workflow.split('\n  evidence:')[1];
    expect(evidence).toMatch(/id: receipt\n/u);
    const upload = evidence?.match(
      /- uses: actions\/upload-artifact@[^\n]*\n\s*if:[^\n]*\n\s*with:\n\s*name: ci-evidence-receipt-[^\n]*\n\s*path: ci-evidence-receipt\.json\n\s*if-no-files-found: error/u,
    )?.[0];
    expect(upload).toContain("steps.receipt.outcome == 'success'");
  });
});

describe('validateJUnitArtifacts', () => {
  const expected = [
    'junit-root-2',
    ...Array.from({ length: 11 }, (_, index) => `junit-tests-${index}-2`),
  ];
  const report = (body = '<testcase name="passes"/>') =>
    new TextEncoder().encode(`<testsuite>${body}</testsuite>`);
  const artifacts = () => Object.fromEntries(expected.map((name) => [name, [report()]]));

  test('accepts every expected nonempty, passing JUnit artifact', () => {
    expect(validateJUnitArtifacts(artifacts(), expected)).toEqual(
      Object.fromEntries(expected.map((name) => [name, { reports: 1, testCases: 1 }])),
    );
  });

  test('rejects missing, empty, malformed, and failing required report bundles', () => {
    const cases = [
      (() => {
        const value = artifacts();
        delete value['junit-root-2'];
        return value;
      })(),
      { ...artifacts(), 'junit-root-2': [] },
      { ...artifacts(), 'junit-root-2': [new TextEncoder().encode('<testsuite>')] },
      {
        ...artifacts(),
        'junit-root-2': [new TextEncoder().encode('<testsuite><failure/></testsuite>')],
      },
    ];
    for (const value of cases)
      expect(() => validateJUnitArtifacts(value, expected)).toThrow(CiEvidenceWorkflowError);
  });
});

describe('readJUnitArtifactReports', () => {
  test('rejects oversized reports before reading their contents', () => {
    const directory = artifactFixture();
    writeFileSync(join(directory, 'oversized.xml'), Buffer.alloc(MAX_JUNIT_REPORT_BYTES + 1));
    expect(() => readJUnitArtifactReports(directory)).toThrow('report exceeds maximum size');
  });

  test('accepts a report count at the bound and rejects one above it', () => {
    const directory = artifactFixture();
    for (let index = 0; index < MAX_JUNIT_REPORTS; index += 1)
      writeFileSync(join(directory, `${index}.xml`), '<testsuite/>');
    expect(readJUnitArtifactReports(directory)).toHaveLength(MAX_JUNIT_REPORTS);
    writeFileSync(join(directory, `${MAX_JUNIT_REPORTS}.xml`), '<testsuite/>');
    expect(() => readJUnitArtifactReports(directory)).toThrow('too many reports');
  });

  test('covers the repository workspace inventory with room to grow', () => {
    // One report per workspace, and the root and sharded lanes' reports besides (23 in the heavy
    // run of 2026-12-18). Half as many again as the workspaces, plus the lanes, must fit, so the
    // next workspace addition that crowds the bound fails here and not in the hosted aggregate.
    const globs = (
      JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
        workspaces: string[];
      }
    ).workspaces;
    const workspaces = globs.flatMap((glob) => [
      ...new Bun.Glob(`${glob}/package.json`).scanSync({ cwd: process.cwd() }),
    ]);
    expect(workspaces.length).toBeGreaterThan(0);
    expect(Math.ceil(workspaces.length * 1.5) + 64).toBeLessThanOrEqual(MAX_JUNIT_REPORTS);
  });
});

afterAll(() => {
  for (const directory of fixtures) rmSync(directory, { recursive: true, force: true });
});
