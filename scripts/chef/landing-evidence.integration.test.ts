import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseArguments as parseCaptureArguments } from '../../applications/interborough/scripts/design-review-capture.ts';
import { FIXTURE_RASTERIZATION_FLAG } from '../../components/examples/browser/fixture-support/scripts/historical-capture.ts';
import { captureInventory } from './capture-inventory.ts';
import { ciEvidenceRequestKey, type CiEvidenceRequest } from './ci-evidence.ts';
import { batchVerificationPlanDigest } from './delivery-completion.ts';
import type { LoadedDeliveryVerification } from './delivery-verification.ts';
import { comparisonDigest, designVerdictPath, run as recordVerdict } from './design-verdict.ts';
import { createExecutionStateStore } from './execution-state.ts';
import { recordCarry } from './landing-comparison.ts';
import {
  ACCORDION_FIXTURE,
  BUTTON_FIXTURE,
  CAPTURE_PRODUCER,
  captureScope,
  changedAnswer,
  COMPARISON_OTHER_SPEC,
  COMPARISON_PANEL_SPEC,
  COMPARISON_SPEC,
  comparisonAnswers,
  DATA_GRID_FIXTURE,
  fixtureBatch,
  jobsAnswer,
  landingIdentity,
  mockCaptureInventory,
  runsAnswer,
  unchangedReport,
  VALID_FIXTURE,
} from './landing-evidence.test-support.ts';
import { validateLandingEvidence } from './landing-evidence.ts';
import type { Runner, RunnerResult } from './process-runner.ts';
import {
  assignmentVersion,
  computeEvidencePlan,
  computeVisualEvidencePlan,
  createVerificationPlan,
  type Assignment,
} from './verification-plan.ts';

const directory = mkdtempSync(join(tmpdir(), 'chef-landing-evidence-'));
function loadedVerification(): LoadedDeliveryVerification {
  const base = 'a'.repeat(40);
  const repository = 'acme/widgets';
  const assignment: Assignment = {
    version: assignmentVersion,
    identity: { identifier: 'COR-1', revision: 'fixture', repository, base, digest: '' },
    criteria: [],
    ownedPaths: [],
    exclusions: [],
    dependencies: [],
    sourceReferences: [],
    designRows: [],
    deliveryBoundary: 'merge',
    allowedConsequentialActions: ['merge'],
    classification: 'no-behavior',
  };
  const plan = createVerificationPlan({ assignment, commands: [], policy: 'fixture' });
  const request: LoadedDeliveryVerification['request'] = {
    repository,
    base,
    revision: 'b'.repeat(40),
    integrationTree: 'c'.repeat(40),
    worktree: directory,
    environment: 'linux',
    authority: { runId: 'run', ownerId: 'owner', resource: 'fixture', generation: 1 },
    operationId: 'operation',
    members: [
      {
        assignment,
        plan: { ...plan, obligations: [] },
        providerRuns: [],
        track: false,
        requestedClose: false,
        changes: [],
        blockers: [],
      },
    ],
  };
  request.ciEvidence = [
    landingIdentity(request, {
      verificationPlanDigest: batchVerificationPlanDigest(request.members),
    }),
  ];
  return {
    request,
    state: createExecutionStateStore({
      stateDirectory: join(directory, 'state'),
      hostId: 'fixture',
    }),
    file: join(directory, 'verification.json'),
    digest: '',
  };
}

afterAll(() => rmSync(directory, { recursive: true, force: true }));

const fullReceiptJobs = {
  root: 'success',
  'root-browser-fixtures': 'success',
  workspaces: 'success',
  tests: 'success',
  'tests-slow': 'success',
  browser: 'success',
  'visual-fixture-nightly': 'success',
  'test-durations': 'success',
} as const;

async function evidence(
  paths: string[],
  duplicate:
    | { id: number; status: string; conclusion: string; pinned?: boolean; noJobs?: boolean }
    | undefined,
  receiptJobs?: Record<string, 'success' | 'not-applicable'>,
  checkedTree?: string,
  actualIntegrationTree?: string,
  actualBase?: string,
  overrides?: Record<string, RunnerResult>,
): Promise<string | undefined> {
  const loaded = loadedVerification();
  const { request } = loaded;
  const listed = [
    { id: 4242, head_sha: request.revision },
    ...(duplicate === undefined
      ? []
      : [
          {
            id: duplicate.id,
            head_sha: request.revision,
            path: '.github/workflows/pull-request.yml',
            status: duplicate.status,
            conclusion: duplicate.conclusion,
          },
        ]),
  ];
  if (duplicate?.pinned === true && request.ciEvidence?.[0] !== undefined) {
    const identity: Omit<CiEvidenceRequest, 'requestKey'> = {
      ...request.ciEvidence[0],
      event: 'pull_request',
      workflow: 'Pull request',
      workflowPath: '.github/workflows/pull-request.yml',
    };
    request.ciEvidence.push({ ...identity, requestKey: ciEvidenceRequestKey(identity) });
    for (const member of request.members) {
      member.providerRuns.push({
        id: duplicate.id,
        attempt: 1,
        obligation: 'AC1:pull-request',
        job: 'Evidence aggregate',
        workflow: identity.workflow,
        workflowPath: identity.workflowPath,
        event: 'pull_request',
      });
    }
  }
  const answers = {
    ...runsAnswer(request.repository, request.revision, listed),
    ...jobsAnswer(request.repository),
    ...changedAnswer(request.base, request.revision, paths),
    ...comparisonAnswers(request.base, request.revision, paths),
    ...overrides,
    ...(duplicate === undefined
      ? {}
      : duplicate.noJobs
        ? {
            [`api repos/${request.repository}/actions/runs/${duplicate.id}/jobs?per_page=100`]: {
              code: 0,
              stderr: '',
              stdout: '{"jobs":[]}',
            },
          }
        : jobsAnswer(
            request.repository,
            duplicate.id,
            duplicate.conclusion === 'failure' ? 'failure' : 'success',
          )),
  };
  const runner: Runner = (command, options) =>
    answers[command.slice(1).join(' ') + (options?.input ?? '')] ?? {
      code: 1,
      stdout: '',
      stderr: 'unexpected command',
    };
  return validateLandingEvidence(
    loaded,
    {
      route: 'pull-request',
      defaultBranch: 'main',
      integrationTree: actualIntegrationTree ?? request.integrationTree,
      incomingBase: actualBase ?? request.base,
    },
    {
      runner,
      ciProvider: {
        async findRuns(identity) {
          const id = identity.workflowPath.endsWith('pull-request.yml') ? duplicate?.id : 4242;
          return [
            {
              id: id ?? 4242,
              attempt: 1,
              repository: identity.repository,
              head: request.revision,
              base: request.base,
              integrationTree: request.integrationTree,
              event: identity.event,
              workflow: identity.workflow,
              workflowPath: identity.workflowPath,
              workflowRevision: identity.workflowRevision,
              verificationPlanDigest: identity.verificationPlanDigest,
              requestKey: identity.requestKey,
              receiptRequestKey: identity.requestKey,
              checkedRevision: request.revision,
              checkedTree: checkedTree ?? request.integrationTree,
              receiptJobs: receiptJobs ?? fullReceiptJobs,
              jobs: ['Evidence aggregate'],
            },
          ];
        },
      },
    },
  );
}

// spawn-free: an in-process Runner and CI provider supply all Git and GitHub observations.

test('reuses a complete manual full receipt only for an unpinned pending pull-request run', async () => {
  const pending = { id: 4243, status: 'in_progress', conclusion: '' };
  expect(await evidence(['scripts/chef/landing-evidence.ts'], pending)).toBeUndefined();
  expect(
    await evidence(['a.ts'], pending, { ...fullReceiptJobs, 'extra-required-lane': 'success' }),
  ).toBeUndefined();
  expect(
    await evidence(['scripts/chef/landing-evidence.ts'], {
      ...pending,
      status: 'queued',
      noJobs: true,
    }),
  ).toBeUndefined();
  expect(
    await evidence(
      ['scripts/chef/landing-evidence.ts'],
      undefined,
      undefined,
      undefined,
      '0'.repeat(40),
    ),
  ).toBeUndefined();
  expect(await evidence(['.github/workflows/pull-request.yml'], pending)).toContain(
    'has not finished',
  );
  expect(await evidence(['package.json'], pending)).toContain('has not finished');
  expect(await evidence(['turbo.json'], pending)).toContain('has not finished');
});

// spawn-free: an in-process Runner and CI provider supply all Git and GitHub observations.
test('a delivery receipt accounts for every required and optional job', async () => {
  const pending = { id: 4243, status: 'in_progress', conclusion: '' };
  const skipped = {
    ...fullReceiptJobs,
    browser: 'not-applicable',
    'visual-fixture-nightly': 'not-applicable',
  } as const;
  expect(await evidence(['a.ts'], pending, skipped)).toBeUndefined();
  expect(await evidence(['a.ts'], pending, { ...skipped, browser: 'success' })).toBeUndefined();
  for (const key of [
    'root',
    'root-browser-fixtures',
    'workspaces',
    'tests',
    'tests-slow',
    'test-durations',
  ] as const) {
    expect(await evidence(['a.ts'], pending, { ...skipped, [key]: 'not-applicable' })).toContain(
      'does not have a complete full receipt',
    );
  }
  for (const key of Object.keys(skipped)) {
    const incomplete: Record<string, 'success' | 'not-applicable'> = { ...skipped };
    delete incomplete[key];
    expect(await evidence(['a.ts'], pending, incomplete)).toContain(
      'does not have a complete full receipt',
    );
  }
});

// spawn-free: an in-process Runner and CI provider supply all Git and GitHub observations.

test('keeps pinned, failed, incomplete, and wrong-tree evidence blocking', async () => {
  expect(
    await evidence(['a.ts'], { id: 4243, status: 'in_progress', conclusion: '', pinned: true }),
  ).toContain('has not finished');
  expect(
    await evidence(['a.ts'], { id: 4243, status: 'in_progress', conclusion: 'failure' }),
  ).toContain('concluded failure');
  expect(
    await evidence(['a.ts'], { id: 4243, status: 'in_progress', conclusion: '' }, {}),
  ).toContain('does not have a complete full receipt');
  expect(await evidence(['a.ts'], undefined, {})).toContain(
    'does not have a complete full receipt',
  );
  expect(
    await evidence(
      ['a.ts'],
      { id: 4243, status: 'in_progress', conclusion: '' },
      undefined,
      '0'.repeat(40),
    ),
  ).toContain(`checked tree ${'0'.repeat(40)}`);
  expect(
    await evidence(
      ['a.ts'],
      { id: 4243, status: 'in_progress', conclusion: '' },
      undefined,
      undefined,
      '0'.repeat(40),
    ),
  ).toContain('has not finished');
});

const UI_PATH = 'applications/interborough/src/routes/schedules/page.svelte';
const SHARED_PATHS = ['components/core/src/button.ts', 'components/core/src/input.ts'];

function withComparisonArtifacts(evidenceHead?: string) {
  const { request, state } = loadedVerification();
  const prefix = designVerdictPath(state.stateDirectory, evidenceHead ?? request.revision).replace(
    /\.verdicts$/,
    '',
  );
  const comparisonDirectory = mkdtempSync(join(directory, 'comparison-'));
  const rows = join(comparisonDirectory, 'rows');
  const report = join(comparisonDirectory, 'diff-report.json');
  const screens = join(comparisonDirectory, 'screens.txt');
  const scopePath = join(comparisonDirectory, 'scope.json');
  const fixtureReport = join(comparisonDirectory, 'fixture-diff.json');
  const fixtureScreens = join(comparisonDirectory, 'fixture-screens.txt');
  const staging = join(
    state.stateDirectory,
    'design-verdicts',
    `.${request.revision}.comparison-staging`,
  );
  mkdirSync(join(state.stateDirectory, 'design-verdicts'), { recursive: true });
  writeFileSync(rows, 'row | matches |\n');
  const baseline = request.base;
  const head = evidenceHead ?? request.revision;
  const unchanged = unchangedReport(baseline, head);
  const scope = captureScope(baseline, head, [UI_PATH]);
  const output = (suffix: string) => `${prefix}.${suffix}`;
  const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value));
  function record({
    captured = unchanged,
    selected = captureScope(captured.beforeSha, head, [UI_PATH]),
    verdicts = '',
    producerReportDigest = undefined as string | undefined,
    fixture = false,
    fixtureBefore = baseline,
    fixtureVerdicts = '',
    fixtureData = unchangedReport(fixtureBefore, head),
    additionalCaptures = undefined as string | undefined,
  } = {}) {
    writeJson(report, captured);
    writeJson(scopePath, {
      ...selected,
      reportDigest: producerReportDigest ?? comparisonDigest(readFileSync(report)),
    });
    writeFileSync(screens, verdicts);
    writeJson(fixtureReport, fixtureData);
    writeFileSync(fixtureScreens, fixtureVerdicts);
    return recordVerdict([
      'record',
      '--head',
      head,
      '--file',
      rows,
      '--state-directory',
      state.stateDirectory,
      '--capture-diff',
      report,
      '--capture-screens',
      screens,
      ...(fixture ? ['--fixture-diff', fixtureReport, '--fixture-screens', fixtureScreens] : []),
      ...(additionalCaptures ? ['--additional-captures', additionalCaptures] : []),
    ]);
  }
  return {
    baseline,
    head,
    successor: request.revision,
    stateDirectory: state.stateDirectory,
    rows,
    directory: comparisonDirectory,
    record(options?: Parameters<typeof record>[0]) {
      expect(record(options).code).toBe(0);
    },
    tryRecord: record,
    unchanged,
    scope,
    staging,
    output,
    writeJson,
    check: (paths = [UI_PATH], overrides?: Record<string, RunnerResult>, incomingBase?: string) =>
      evidence(paths, undefined, undefined, undefined, undefined, incomingBase, overrides),
    cleanup: () =>
      rmSync(join(state.stateDirectory, 'design-verdicts'), { recursive: true, force: true }),
  };
}

// A pure move is proven by the full run and structural comparison, not by pixels (owner, 2026-12-13).
// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('a head whose only interface changes are identical moves needs no comparison', async () => {
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const moved = [
    ['components/predecessor/src/button.ts', 'components/core/src/button.ts'],
    ['components/predecessor/src/input.ts', 'components/core/src/input.ts'],
  ] as const;
  const paths = moved.flat();
  const answers = changedAnswer(base, head, paths, moved);
  expect(
    await evidence(paths, undefined, undefined, undefined, undefined, undefined, answers),
  ).toBe(undefined);
  // One moved file that also changed is a rename below R100: both sides stay interface paths.
  const edited = changedAnswer(base, head, paths, [moved[0]]);
  expect(
    await evidence(paths, undefined, undefined, undefined, undefined, undefined, edited),
  ).toContain('requires');
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('an Interborough-only change requires the comparison even with passing rows', async () => {
  const comparison = withComparisonArtifacts();
  try {
    writeFileSync(comparison.output('verdicts'), readFileSync(comparison.rows));
    expect(await comparison.check()).toContain(`${comparison.head}.comparison.json`);
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('lands a scoped zero-change capture and keeps the rows and publication gates', async () => {
  const comparison = withComparisonArtifacts();
  try {
    comparison.record();
    expect(await comparison.check()).toBeUndefined();
    const moved = 'd'.repeat(40);
    expect(
      await comparison.check(
        [UI_PATH],
        {
          [`merge-base --is-ancestor ${comparison.baseline} ${moved}`]: {
            code: 0,
            stdout: '',
            stderr: '',
          },
        },
        moved,
      ),
    ).toBeUndefined();
    writeFileSync(comparison.output('verdicts'), 'row | drifted | changed spacing\n');
    expect(await comparison.check()).toContain('failing rows: row: drifted');
    mkdirSync(comparison.staging);
    expect(await comparison.check()).toContain('design evidence is being published');
    rmSync(comparison.output('comparison.json'));
    expect(await comparison.check()).toContain('design evidence is being published');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('carries an approved comparison to a test-only successor and keeps the archived evidence unmodified', async () => {
  const approved = 'e'.repeat(40);
  const comparison = withComparisonArtifacts(approved);
  const reply = (stdout = '', code = 0): RunnerResult => ({ code, stdout, stderr: '' });
  const names = (paths: string[]) => reply(paths.map((path) => `${path}\0`).join(''));
  const walk = 'applications/interborough/src/application/view-states-walk.test.ts';
  const git = (between: string[]) => ({
    ...comparisonAnswers(comparison.baseline, approved, [UI_PATH]),
    ...changedAnswer(comparison.baseline, approved, [UI_PATH]),
    [`merge-base --is-ancestor ${approved} ${comparison.successor}`]: reply(),
    [`diff --name-only -z --no-renames ${approved} ${comparison.successor}`]: names(between),
  });
  const runnerFor =
    (answers: Record<string, RunnerResult>): Runner =>
    (command) =>
      answers[command.slice(1).join(' ')] ?? reply('', 1);
  const receiptPath = designVerdictPath(comparison.stateDirectory, comparison.successor).replace(
    /\.verdicts$/,
    '.comparison-carry.json',
  );
  const record = (between: string[]) =>
    recordCarry({
      approved,
      successor: comparison.successor,
      approvedBy: 'design-reviewer',
      stateDirectory: comparison.stateDirectory,
      worktree: directory,
      runner: runnerFor(git(between)),
    });
  try {
    comparison.record();
    const archived = ['comparison.json', 'verdicts', 'capture-diff.json', 'capture-scope.json'].map(
      (suffix) => readFileSync(comparison.output(suffix)),
    );
    // Without a receipt the successor has no comparison of its own.
    expect(await comparison.check([UI_PATH, walk], git([walk]))).toContain(
      `${comparison.successor}.comparison.json`,
    );

    // A change that reaches runtime source is refused when recording and again when verifying.
    const runtime = 'applications/interborough/src/routes/schedules/page.svelte';
    expect(record([runtime]).output).toContain(`${runtime} (runtime-source)`);
    expect(existsSync(receiptPath)).toBe(false);

    expect(record([walk]).code).toBe(0);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    expect(receipt).toMatchObject({
      approvedHead: approved,
      successorHead: comparison.successor,
      equivalence: 'unit-tests-only',
      checked: [{ path: walk, class: 'unit-test' }],
      approvedBy: 'design-reviewer',
    });
    expect(await comparison.check([UI_PATH, walk], git([walk]))).toBeUndefined();
    // A carry replaces the comparison only: the successor's own failing verdict rows still block.
    const ownVerdicts = designVerdictPath(comparison.stateDirectory, comparison.successor);
    writeFileSync(ownVerdicts, 'row | regressed | changed spacing\n');
    expect(await comparison.check([UI_PATH, walk], git([walk]))).toContain(
      'failing rows: row: regressed',
    );
    rmSync(ownVerdicts);
    expect(await comparison.check([UI_PATH, walk], git([walk]))).toBeUndefined();
    // The same receipt does not cover a successor that also changed runtime source.
    expect(await comparison.check([UI_PATH, walk], git([walk, runtime]))).toContain(
      'need new captures',
    );
    // The verifier reads the archived evidence and never rewrites it to name the successor.
    const after = ['comparison.json', 'verdicts', 'capture-diff.json', 'capture-scope.json'].map(
      (suffix) => readFileSync(comparison.output(suffix)),
    );
    expect(after).toEqual(archived);
    expect(JSON.parse(readFileSync(comparison.output('comparison.json'), 'utf8')).head).toBe(
      approved,
    );

    // The approval is bound to the exact recorded bytes.
    writeFileSync(comparison.output('verdicts'), 'row | matches | edited\n');
    expect(await comparison.check([UI_PATH, walk], git([walk]))).toContain('carry receipt');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('refuses malformed, wrong-head, capture-less and adverse comparisons', async () => {
  const comparison = withComparisonArtifacts();
  try {
    comparison.record();
    const marker = comparison.output('comparison.json');
    const valid = readFileSync(marker, 'utf8');
    for (const invalid of ['{', '{}', valid.replace(comparison.head, 'd'.repeat(40))]) {
      writeFileSync(marker, invalid);
      expect(await comparison.check()).toContain('invalid design comparison');
    }
    const parsed = JSON.parse(valid);
    comparison.writeJson(marker, { ...parsed, sources: { ...parsed.sources, capture: null } });
    expect(await comparison.check()).toContain('sources.capture');
    comparison.record({
      captured: {
        ...comparison.unchanged,
        counts: { unchanged: 0, changed: 2, resized: 0, added: 0, removed: 0 },
        screens: [
          { viewport: 'wide', status: 'changed' },
          { viewport: 'narrow', status: 'changed' },
        ],
      },
      verdicts: 'wide | regressed | changed spacing\nnarrow | unsure | needs review\n',
    });
    const problem = await comparison.check();
    expect(problem).toContain('regressed: wide');
    expect(problem).toContain('unsure: narrow');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test.each(['capture', 'fixture'])(
  'checks both %s digests and baseline ancestry',
  async (source) => {
    const comparison = withComparisonArtifacts();
    try {
      const before = 'd'.repeat(40);
      comparison.record({
        fixture: true,
        ...(source === 'fixture'
          ? { fixtureBefore: before }
          : { captured: { ...comparison.unchanged, beforeSha: before } }),
      });
      const ancestor = { code: 0, stdout: '', stderr: '' };
      expect(await comparison.check()).toContain(`${source} comparison beforeSha`);
      expect(
        await comparison.check([UI_PATH], {
          [`merge-base --is-ancestor ${before} ${comparison.head}`]: ancestor,
        }),
      ).toContain(`not a verified ancestor of ${comparison.baseline}`);
      for (const [suffix, digest] of [
        ['diff.json', 'reportDigest'],
        ['screens.txt', 'screensDigest'],
      ]) {
        comparison.record({ fixture: true });
        const path = comparison.output(`${source}-${suffix}`);
        writeFileSync(path, 'altered');
        const problem = await comparison.check();
        expect(problem).toContain(digest);
        expect(problem).toContain(path);
      }
    } finally {
      comparison.cleanup();
    }
  },
);

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('refuses a retargeted report and a changed capture scope', async () => {
  const comparison = withComparisonArtifacts();
  try {
    comparison.record();
    const marker = comparison.output('comparison.json');
    const report = comparison.output('capture-diff.json');
    const parsed = JSON.parse(readFileSync(marker, 'utf8'));
    comparison.writeJson(report, { ...comparison.unchanged, afterSha: comparison.baseline });
    parsed.sources.capture.reportDigest = comparisonDigest(readFileSync(report));
    comparison.writeJson(marker, parsed);
    expect(await comparison.check()).toContain('does not name the candidate');

    comparison.record();
    const scopePath = comparison.output('capture-scope.json');
    const scope = JSON.parse(readFileSync(scopePath, 'utf8'));
    writeFileSync(scopePath, '{}');
    expect(await comparison.check()).toContain('mismatched capture scope');

    const recorded = JSON.parse(readFileSync(marker, 'utf8'));
    for (const reportDigest of [undefined, 'invalid']) {
      comparison.writeJson(scopePath, { ...scope, reportDigest });
      recorded.captureScopeDigest = comparisonDigest(readFileSync(scopePath));
      comparison.writeJson(marker, recorded);
      expect(await comparison.check()).toContain('invalid capture scope: reportDigest');
    }
    expect(comparison.tryRecord({ producerReportDigest: 'invalid' }).output).toContain(
      'invalid capture scope: reportDigest',
    );

    comparison.record({ fixture: true });
    expect(await comparison.check()).toBeUndefined();
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('refuses an unrelated scope, changed path omissions, asymmetric renders and empty comparisons', async () => {
  const comparison = withComparisonArtifacts();
  try {
    comparison.record({
      selected: captureScope(
        comparison.baseline,
        comparison.head,
        [UI_PATH],
        COMPARISON_OTHER_SPEC,
      ),
    });
    expect(await comparison.check()).toContain('do not match the evidence plan');
    comparison.record({ selected: { ...comparison.scope, changedInterfacePaths: [] } });
    expect(await comparison.check()).toContain('paths do not match the Git diff');
    comparison.record();
    const scopePath = comparison.output('capture-scope.json');
    const markerPath = comparison.output('comparison.json');
    const stored = JSON.parse(readFileSync(scopePath, 'utf8'));
    const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
    const selected = { ...comparison.scope, renders: { ...comparison.scope.renders, after: [] } };
    const refusal = 'after renders do not match the selection';
    expect(comparison.tryRecord({ selected }).output).toContain(refusal);
    comparison.writeJson(scopePath, { ...stored, renders: selected.renders });
    marker.captureScopeDigest = comparisonDigest(readFileSync(scopePath));
    comparison.writeJson(markerPath, marker);
    expect(await comparison.check()).toContain(refusal);
    comparison.record({
      captured: {
        ...comparison.unchanged,
        counts: { ...comparison.unchanged.counts, unchanged: 0 },
        screens: [],
      },
    });
    expect(await comparison.check()).toContain('records an empty comparison');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('normalizes hosted interface paths while requiring every raw path to exist in the diff', async () => {
  const comparison = withComparisonArtifacts();
  const paths = [
    UI_PATH,
    UI_PATH.replace('.svelte', '.test.ts'),
    UI_PATH.replace('.svelte', '.md'),
  ] as const;
  try {
    const hosted = captureScope(comparison.baseline, comparison.head, [...paths]);
    comparison.record({ selected: hosted });
    expect(await comparison.check([...paths])).toBeUndefined();

    comparison.record();
    expect(await comparison.check([...paths])).toBeUndefined();

    const [page, colocatedTest] = paths;
    for (const changedInterfacePaths of [
      [
        page,
        colocatedTest,
        'applications/interborough/src/routes/schedules/other.test.ts',
      ].toSorted(),
      hosted.changedInterfacePaths.toReversed(),
      [...hosted.changedInterfacePaths, colocatedTest].toSorted(),
    ]) {
      comparison.record({ selected: { ...hosted, changedInterfacePaths } });
      expect(await comparison.check([...paths])).toContain('paths do not match the Git diff');
    }
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('requires every shared interface path to have a named witness reviewed for this capture', async () => {
  const comparison = withComparisonArtifacts();
  try {
    comparison.record({
      selected: captureScope(comparison.baseline, comparison.head, SHARED_PATHS),
    });
    const file = comparison.output('comparison-review.json');
    const receipt = {
      head: comparison.head,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
      ],
      witnesses: Object.fromEntries(SHARED_PATHS.map((path) => [path, [COMPARISON_SPEC]])),
    };
    expect(await comparison.check(SHARED_PATHS)).toContain('missing independent comparison review');
    comparison.writeJson(file, { ...receipt, head: comparison.baseline });
    expect(await comparison.check(SHARED_PATHS)).toContain('does not match the candidate');
    const [first = ''] = SHARED_PATHS;
    comparison.writeJson(file, { ...receipt, witnesses: { [first]: [COMPARISON_SPEC] } });
    expect(await comparison.check(SHARED_PATHS)).toContain('every unresolved interface path');
    comparison.writeJson(file, {
      ...receipt,
      witnesses: { ...receipt.witnesses, [first]: [COMPARISON_OTHER_SPEC] },
    });
    expect(await comparison.check(SHARED_PATHS)).toContain('outside the capture selection');
    comparison.writeJson(file, receipt);
    expect(await comparison.check(SHARED_PATHS)).toContain('require a focused fixture comparison');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: committed sources and the registry are supplied as archived Git observations.
test('admits the independently reviewed Quick settings overlay witness and refuses an incomplete receipt', async () => {
  const comparison = withComparisonArtifacts();
  const quickSettings = 'applications/interborough/src/application/shell/quick-settings.svelte';
  const settingsCopy = 'applications/interborough/src/application/copy/settings.ts';
  const witness = 'applications/interborough/tests/e2e/shell-chrome.spec.ts';
  const paths = [quickSettings, settingsCopy];
  const before = "export const QUICK_SETTINGS_COPY = { trigger: 'Quick settings' };";
  const after =
    "export const QUICK_SETTINGS_COPY = { trigger: 'Quick settings', triggerHelp: 'Theme and sidebar' };";
  const quickBefore = `<script lang="ts">
  import {
    ThemeSwitch,
  } from '@lostgradient/cinder';
</script>
{#snippet trigger()}
    <Button
      variant="ghost"
      iconOnly
      quiet
      class="weft-shell-topbar-control"
      aria-label={QUICK_SETTINGS_COPY.trigger}
      title={QUICK_SETTINGS_COPY.trigger}
      onclick={() => (open = !open)}
    >
      <SlidersHorizontal aria-hidden="true" size={16} />
    </Button>
{/snippet}`;
  const quickAfter = quickBefore
    .replace('    ThemeSwitch,\n', '    ThemeSwitch,\n    Tooltip,\n')
    .replace(
      '    <Button\n      variant="ghost"\n      iconOnly\n      quiet\n      class="weft-shell-topbar-control"\n      aria-label={QUICK_SETTINGS_COPY.trigger}\n      title={QUICK_SETTINGS_COPY.trigger}\n      onclick={() => (open = !open)}\n    >\n      <SlidersHorizontal aria-hidden="true" size={16} />\n    </Button>',
      '    <Tooltip text={QUICK_SETTINGS_COPY.triggerHelp}>\n      <Button\n        variant="ghost"\n        iconOnly\n        quiet\n        class="weft-shell-topbar-control"\n        aria-label={QUICK_SETTINGS_COPY.trigger}\n        onclick={() => (open = !open)}\n      >\n        <SlidersHorizontal aria-hidden="true" size={16} />\n      </Button>\n    </Tooltip>',
    );
  const names = (entries: string[]) => ({ code: 0, stdout: entries.join('\0') + '\0', stderr: '' });
  const overrides = {
    [`show ${comparison.baseline}:${CAPTURE_PRODUCER}`]: mockCaptureInventory([witness]),
    [`show ${comparison.head}:${CAPTURE_PRODUCER}`]: mockCaptureInventory([witness]),
    [`ls-tree -r --name-only -z ${comparison.baseline}`]: names([
      settingsCopy,
      quickSettings,
      witness,
      CAPTURE_PRODUCER,
    ]),
    [`ls-tree -r --name-only -z ${comparison.head}`]: names([...paths, witness, CAPTURE_PRODUCER]),
    [`show ${comparison.baseline}:${settingsCopy}`]: { code: 0, stdout: before, stderr: '' },
    [`show ${comparison.head}:${settingsCopy}`]: { code: 0, stdout: after, stderr: '' },
    [`show ${comparison.baseline}:${quickSettings}`]: { code: 0, stdout: quickBefore, stderr: '' },
    [`show ${comparison.head}:${quickSettings}`]: { code: 0, stdout: quickAfter, stderr: '' },
    [`show ${comparison.head}:${witness}`]: {
      code: 0,
      stdout: "captureForDesignReview(page, { route: '/' })",
      stderr: '',
    },
  };
  try {
    const frames = {
      closed: {
        light: 'screens/shell-chrome--sample-world--root--shell-home--1280--light.png',
        dark: 'screens/shell-chrome--sample-world--root--shell-home--1280--dark.png',
      },
      opened: {
        light:
          'screens/shell-chrome--sample-world--root--quick-settings-tooltip-open--1280--light.png',
        dark: 'screens/shell-chrome--sample-world--root--quick-settings-tooltip-open--1280--dark.png',
      },
    };
    comparison.record({
      selected: captureScope(
        comparison.baseline,
        comparison.head,
        paths,
        witness,
        'showcase',
        'both',
      ),
      captured: {
        ...comparison.unchanged,
        counts: { unchanged: 4, changed: 0, added: 0, removed: 0, resized: 0 },
        screens: Object.values(frames).flatMap((states) =>
          Object.values(states).map((viewport) => ({ viewport, status: 'unchanged' as const })),
        ),
      },
    });
    const receipt = {
      head: comparison.head,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
      ],
      witnesses: Object.fromEntries(paths.map((path) => [path, [witness]])),
      mountedOverlayWitnesses: { [witness]: frames },
    };
    const missingReview = await comparison.check(paths, overrides);
    expect(missingReview).toEqual(expect.any(String));
    expect(missingReview).toContain('missing independent comparison review');
    comparison.writeJson(comparison.output('comparison-review.json'), {
      ...receipt,
      mountedOverlayWitnesses: {},
    });
    expect(await comparison.check(paths, overrides)).toContain('closed and opened mounted overlay');
    comparison.writeJson(comparison.output('comparison-review.json'), receipt);
    expect(await comparison.check(paths, overrides)).toBeUndefined();

    comparison.writeJson(comparison.output('comparison-review.json'), {
      ...receipt,
      mountedOverlayWitnesses: {
        [witness]: {
          opened: { dark: frames.opened.dark, light: frames.opened.light },
          closed: { dark: frames.closed.dark, light: frames.closed.light },
        },
      },
    });
    expect(await comparison.check(paths, overrides)).toBeUndefined();

    comparison.record({
      selected: captureScope(
        comparison.baseline,
        comparison.head,
        paths,
        witness,
        'showcase',
        'both',
      ),
      captured: {
        ...comparison.unchanged,
        counts: { unchanged: 3, changed: 0, added: 0, removed: 1, resized: 0 },
        screens: [
          { viewport: frames.closed.light, status: 'unchanged' as const },
          { viewport: frames.closed.dark, status: 'unchanged' as const },
          { viewport: frames.opened.light, status: 'unchanged' as const },
          { viewport: frames.opened.dark, status: 'removed' as const },
        ],
      },
      verdicts: `${frames.opened.dark} | same | candidate frame was removed\n`,
    });
    comparison.writeJson(comparison.output('comparison-review.json'), {
      ...receipt,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
      ],
    });
    expect(await comparison.check(paths, overrides)).toContain('does not prove both schemes');

    const additionalOther = 'applications/interborough/tests/e2e/hooks.spec.ts';
    const overlayDirectory = join(comparison.directory, 'overlay');
    const overlayReport = join(overlayDirectory, 'diff-report.json');
    const overlayScreens = join(overlayDirectory, 'screens.txt');
    const overlayScope = join(overlayDirectory, 'scope.json');
    const additionalCaptures = join(comparison.directory, 'captures.json');
    const primaryScope = captureScope(
      comparison.baseline,
      comparison.head,
      paths,
      additionalOther,
      'showcase',
      'both',
    );
    const overlayCaptureScope = captureScope(
      comparison.baseline,
      comparison.head,
      paths,
      witness,
      'showcase',
      'both',
    );
    const overlayReportData = {
      ...comparison.unchanged,
      counts: { unchanged: 4, changed: 0, added: 0, removed: 0, resized: 0 },
      screens: Object.values(frames).flatMap((states) =>
        Object.values(states).map((viewport) => ({ viewport, status: 'unchanged' as const })),
      ),
    };
    const primaryReportData = {
      ...comparison.unchanged,
      counts: { unchanged: 1, changed: 0, added: 0, removed: 0, resized: 0 },
      screens: [
        {
          viewport: 'screens/hooks--sample-world--root--hooks--1280--light.png',
          status: 'unchanged' as const,
        },
      ],
    };
    mkdirSync(overlayDirectory);
    comparison.writeJson(additionalCaptures, [
      { diff: 'overlay/diff-report.json', screens: 'overlay/screens.txt' },
    ]);
    comparison.writeJson(overlayReport, overlayReportData);
    comparison.writeJson(overlayScope, {
      ...overlayCaptureScope,
      reportDigest: comparisonDigest(readFileSync(overlayReport)),
    });
    writeFileSync(overlayScreens, '');
    const additionalOverrides = {
      ...overrides,
      [`show ${comparison.baseline}:${CAPTURE_PRODUCER}`]: mockCaptureInventory([
        witness,
        additionalOther,
      ]),
      [`show ${comparison.head}:${CAPTURE_PRODUCER}`]: mockCaptureInventory([
        witness,
        additionalOther,
      ]),
      [`ls-tree -r --name-only -z ${comparison.baseline}`]: names([
        settingsCopy,
        quickSettings,
        witness,
        additionalOther,
        CAPTURE_PRODUCER,
      ]),
      [`ls-tree -r --name-only -z ${comparison.head}`]: names([
        ...paths,
        witness,
        additionalOther,
        CAPTURE_PRODUCER,
      ]),
      [`show ${comparison.head}:${additionalOther}`]: {
        code: 0,
        stdout: "captureForDesignReview(page, { route: '/hooks' })",
        stderr: '',
      },
    };
    comparison.record({
      captured: primaryReportData,
      selected: primaryScope,
      additionalCaptures,
    });
    comparison.writeJson(comparison.output('comparison-review.json'), {
      ...receipt,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
        comparisonDigest(readFileSync(overlayScope)),
      ].toSorted(),
    });
    expect(await comparison.check(paths, additionalOverrides)).toBeUndefined();

    comparison.record({
      selected: captureScope(comparison.baseline, comparison.head, paths, witness),
      captured: {
        ...comparison.unchanged,
        counts: { unchanged: 4, changed: 0, added: 0, removed: 0, resized: 0 },
        screens: Object.values(frames).flatMap((states) =>
          Object.values(states).map((viewport) => ({ viewport, status: 'unchanged' as const })),
        ),
      },
    });
    comparison.writeJson(comparison.output('comparison-review.json'), {
      ...receipt,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
      ],
    });
    expect(await comparison.check(paths, overrides)).toContain('both schemes');

    comparison.record({
      selected: captureScope(
        comparison.baseline,
        comparison.head,
        paths,
        witness,
        'showcase',
        'both',
      ),
      captured: {
        ...comparison.unchanged,
        counts: { unchanged: 3, changed: 0, added: 0, removed: 0, resized: 0 },
        screens: [frames.closed.light, frames.closed.dark, frames.opened.light].map((viewport) => ({
          viewport,
          status: 'unchanged' as const,
        })),
      },
    });
    comparison.writeJson(comparison.output('comparison-review.json'), {
      ...receipt,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
      ],
    });
    expect(await comparison.check(paths, overrides)).toContain('does not prove both schemes');

    const topbar = 'applications/interborough/src/application/shell/topbar.svelte';
    const other = 'applications/interborough/tests/e2e/hooks.spec.ts';
    const widePaths = [...paths, topbar];
    const wideOverrides = {
      ...overrides,
      [`show ${comparison.baseline}:${CAPTURE_PRODUCER}`]: mockCaptureInventory([witness, other]),
      [`show ${comparison.head}:${CAPTURE_PRODUCER}`]: mockCaptureInventory([witness, other]),
      [`ls-tree -r --name-only -z ${comparison.baseline}`]: names([
        settingsCopy,
        witness,
        other,
        CAPTURE_PRODUCER,
      ]),
      [`ls-tree -r --name-only -z ${comparison.head}`]: names([
        ...widePaths,
        witness,
        other,
        CAPTURE_PRODUCER,
      ]),
      [`show ${comparison.head}:${topbar}`]: { code: 0, stdout: '<header></header>', stderr: '' },
      [`show ${comparison.head}:${other}`]: {
        code: 0,
        stdout: "captureForDesignReview(page, { route: '/hooks' })",
        stderr: '',
      },
    };
    comparison.record({
      selected: captureScope(comparison.baseline, comparison.head, widePaths, witness),
    });
    expect(await comparison.check(widePaths, wideOverrides)).toContain('missing required capture');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('honors a producer-supported panel witness and then requires the fixture source', async () => {
  const comparison = withComparisonArtifacts();
  try {
    comparison.record({
      selected: captureScope(
        comparison.baseline,
        comparison.head,
        SHARED_PATHS,
        COMPARISON_PANEL_SPEC,
      ),
    });
    comparison.writeJson(comparison.output('comparison-review.json'), {
      head: comparison.head,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
      ],
      witnesses: Object.fromEntries(SHARED_PATHS.map((path) => [path, [COMPARISON_PANEL_SPEC]])),
    });
    expect(await comparison.check(SHARED_PATHS)).toContain('require a focused fixture comparison');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the recorder runs in process and the fixture supplies Git and GitHub observations.
test('requires both single-spec capture artifacts for a health route change', async () => {
  const comparison = withComparisonArtifacts();
  const paths = ['applications/interborough/src/routes/health/index.svelte'];
  const states = 'applications/interborough/tests/e2e/health-states.spec.ts';
  const routes = 'applications/interborough/src/application/routes.ts';
  const { baseline, head } = comparison;
  const selected = captureScope(baseline, head, paths, COMPARISON_OTHER_SPEC);
  const secondScope = captureScope(baseline, head, paths, states);
  const inventory = mockCaptureInventory([COMPARISON_OTHER_SPEC, states]);
  const overrides = {
    [`show ${head}:${CAPTURE_PRODUCER}`]: inventory,
    [`show ${baseline}:${CAPTURE_PRODUCER}`]: inventory,
    [`ls-tree -r --name-only -z ${baseline}`]: {
      code: 0,
      stdout: [COMPARISON_OTHER_SPEC, states].join('\0') + '\0',
      stderr: '',
    },
    [`show ${head}:${routes}`]: {
      code: 0,
      stdout: "pattern: '/health', load: () => import('../routes/health/index.svelte'),",
      stderr: '',
    },
    [`show ${head}:${states}`]: {
      code: 0,
      stdout: "captureForDesignReview(page, { route: '/health' })",
      stderr: '',
    },
    [`ls-tree -r --name-only -z ${head}`]: {
      code: 0,
      stdout: [...paths, routes, CAPTURE_PRODUCER, COMPARISON_OTHER_SPEC, states].join('\0') + '\0',
      stderr: '',
    },
  };
  const second = join(comparison.directory, 'second');
  const report = join(second, 'diff-report.json');
  const screens = join(second, 'verdicts.txt');
  const scope = join(second, 'scope.json');
  const additionalCaptures = join(comparison.directory, 'captures.json');
  const secondReport = unchangedReport(baseline, head, 'health-states');
  const writeSecondScope = (selection: typeof secondScope) =>
    comparison.writeJson(scope, {
      ...selection,
      reportDigest: comparisonDigest(readFileSync(report)),
    });
  try {
    mkdirSync(second);
    comparison.writeJson(additionalCaptures, [
      { diff: 'second/diff-report.json', screens: 'second/verdicts.txt' },
    ]);
    comparison.writeJson(report, secondReport);
    writeSecondScope(secondScope);
    writeFileSync(screens, '');
    comparison.record({ selected });
    expect(await comparison.check(paths, overrides)).toContain('do not match the evidence plan');

    comparison.record({ selected, additionalCaptures });
    expect(await comparison.check(paths, overrides)).toBeUndefined();
    const bundle = comparison.output('additional-captures.json');
    const members = JSON.parse(readFileSync(bundle, 'utf8'));
    const marker = comparison.output('comparison.json');
    const originalMarker = readFileSync(marker, 'utf8');
    const primary = comparison.output('capture-diff.json');
    const primaryBytes = readFileSync(primary);
    const secondBytes = readFileSync(report);
    const mismatch = 'capture scope reportDigest does not match the diff report';

    expect(
      comparison.tryRecord({
        selected,
        captured: secondReport,
        producerReportDigest: comparisonDigest(primaryBytes),
      }).output,
    ).toContain(mismatch);
    writeFileSync(report, primaryBytes);
    expect(comparison.tryRecord({ selected, additionalCaptures }).output).toContain(mismatch);
    writeFileSync(report, secondBytes);

    const crossedPrimary = JSON.parse(originalMarker);
    crossedPrimary.sources.capture.reportDigest = comparisonDigest(secondBytes);
    writeFileSync(primary, secondBytes);
    comparison.writeJson(marker, crossedPrimary);
    expect(await comparison.check(paths, overrides)).toContain(mismatch);
    writeFileSync(primary, primaryBytes);

    const crossedBundle = JSON.parse(originalMarker);
    comparison.writeJson(bundle, [{ ...members[0], report: primaryBytes.toString('base64') }]);
    crossedBundle.additionalCaptures.digest = comparisonDigest(readFileSync(bundle));
    comparison.writeJson(marker, crossedBundle);
    expect(await comparison.check(paths, overrides)).toContain(mismatch);
    writeFileSync(marker, originalMarker);

    rmSync(bundle);
    expect(await comparison.check(paths, overrides)).toContain('additional-captures.json');
    members[0].scope = Buffer.from('{}').toString('base64');
    comparison.writeJson(bundle, members);
    expect(await comparison.check(paths, overrides)).toContain('additional-captures.json');

    rmSync(report);
    expect(comparison.tryRecord({ selected, additionalCaptures }).output).toContain(
      'additional capture 1 (second/diff-report.json)',
    );
    comparison.writeJson(report, { ...comparison.unchanged, beforeSha: 'd'.repeat(40) });
    expect(comparison.tryRecord({ selected, additionalCaptures }).output).toContain('baseline');
    comparison.writeJson(report, secondReport);
    writeSecondScope({ ...secondScope, renders: { ...secondScope.renders, after: [] } });
    expect(comparison.tryRecord({ selected, additionalCaptures }).output).toContain(
      'after renders',
    );

    comparison.writeJson(report, {
      ...comparison.unchanged,
      counts: { ...comparison.unchanged.counts, unchanged: 0, changed: 1 },
      screens: [{ viewport: 'health-states', status: 'changed' }],
    });
    writeSecondScope(secondScope);
    writeFileSync(screens, 'health-states | regressed | missing state\n');
    comparison.record({ selected, additionalCaptures });
    expect(await comparison.check(paths, overrides)).toContain(
      'additional capture 1 regressed: health-states',
    );

    const sharedPaths = [...paths, SHARED_PATHS[0]!].toSorted();
    const primaryShared = captureScope(baseline, head, sharedPaths, COMPARISON_OTHER_SPEC);
    comparison.writeJson(report, secondReport);
    writeSecondScope(captureScope(baseline, head, sharedPaths, states));
    writeFileSync(screens, '');
    comparison.record({ selected: primaryShared, additionalCaptures });
    const primaryDigest = comparisonDigest(readFileSync(comparison.output('capture-scope.json')));
    const review = comparison.output('comparison-review.json');
    const receipt = { head, witnesses: { [SHARED_PATHS[0]!]: [states] } };
    comparison.writeJson(review, { ...receipt, captureScopeDigests: [primaryDigest] });
    expect(await comparison.check(sharedPaths, overrides)).toContain(
      'does not match the candidate',
    );
    comparison.writeJson(review, {
      ...receipt,
      captureScopeDigests: [primaryDigest, comparisonDigest(readFileSync(scope))].toSorted(),
    });
    expect(await comparison.check(sharedPaths, overrides)).toContain(
      'require a focused fixture comparison',
    );

    comparison.record({ selected });
    expect(await comparison.check(paths, overrides)).toContain('do not match the evidence plan');
    expect(() => readFileSync(bundle)).toThrow();
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: archived Git reads are supplied by the landing fixture.
test.each(['baseline', 'candidate'] as const)(
  'requires an independent witness when a planned Health comparison is unavailable on the %s',
  async (unavailableOn) => {
    const comparison = withComparisonArtifacts();
    const path = 'applications/interborough/src/routes/health/index.svelte';
    const routes = 'applications/interborough/src/application/routes.ts';
    const behaviorOnly = 'applications/interborough/tests/e2e/health-live.spec.ts';
    const witness = COMPARISON_OTHER_SPEC;
    const { baseline, head } = comparison;
    const files = {
      code: 0,
      stdout: [path, routes, witness, behaviorOnly].join('\0') + '\0',
      stderr: '',
    };
    const overrides = {
      [`show ${head}:${routes}`]: {
        code: 0,
        stdout: "pattern: '/health', load: () => import('../routes/health/index.svelte'),",
        stderr: '',
      },
      [`show ${head}:${behaviorOnly}`]: { code: 0, stdout: "page.goto('/health')", stderr: '' },
      [`ls-tree -r --name-only -z ${head}`]: files,
      [`ls-tree -r --name-only -z ${baseline}`]: files,
      [`show ${head}:${CAPTURE_PRODUCER}`]: mockCaptureInventory(
        unavailableOn === 'candidate' ? [witness] : [witness, behaviorOnly],
      ),
      [`show ${baseline}:${CAPTURE_PRODUCER}`]: mockCaptureInventory(
        unavailableOn === 'baseline' ? [witness] : [witness, behaviorOnly],
      ),
    };
    try {
      comparison.record({ selected: captureScope(baseline, head, [path], witness) });
      const file = comparison.output('comparison-review.json');
      const receipt = {
        head,
        captureScopeDigests: [
          comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
        ],
        witnesses: { [path]: [witness] },
        behavioralGaps: { [path]: [behaviorOnly] },
      };
      comparison.writeJson(file, receipt);
      expect(await comparison.check([path], overrides)).toBeUndefined();

      rmSync(file);
      const missingReview = await comparison.check([path], overrides);
      expect(missingReview).toContain('missing independent comparison review');
      for (const behavioralGaps of [
        {},
        { [path]: [] },
        { [path]: [witness] },
        { ...receipt.behavioralGaps, 'unrelated.svelte': [behaviorOnly] },
      ]) {
        comparison.writeJson(file, { ...receipt, behavioralGaps });
        expect(await comparison.check([path], overrides)).toBeUndefined();
      }
      for (const stale of [{ head: baseline }, { captureScopeDigests: ['stale'] }]) {
        comparison.writeJson(file, { ...receipt, ...stale });
        expect(await comparison.check([path], overrides)).toContain('does not match the candidate');
      }
      comparison.writeJson(file, { ...receipt, witnesses: { [path]: [] } });
      expect(await comparison.check([path], overrides)).toContain('does not match the candidate');
      // An Interborough application path needs a capture witness; a fixture witness never stands in.
      comparison.writeJson(file, {
        ...receipt,
        witnesses: {},
        fixtureWitnesses: { [path]: ['button'] },
      });
      expect(await comparison.check([path], overrides)).toContain(
        'every unresolved interface path',
      );
      comparison.writeJson(file, { ...receipt, witnesses: { [path]: [behaviorOnly] } });
      expect(await comparison.check([path], overrides)).toContain('outside the capture selection');
      comparison.record({ selected: captureScope(baseline, head, [path], behaviorOnly) });
      expect(await comparison.check([path], overrides)).toContain('unavailable');
    } finally {
      comparison.cleanup();
    }
  },
);

// spawn-free: the recorder runs in process with a fixture state directory and stubbed Git and GitHub.
test('refuses capture receipts for the wrong mode, an ambiguous basename or a missing archive file', async () => {
  const comparison = withComparisonArtifacts();
  const { baseline, head } = comparison;
  const duplicate = COMPARISON_SPEC.replace('/e2e/', '/panels/');
  try {
    comparison.record({
      selected: captureScope(baseline, head, [UI_PATH], COMPARISON_SPEC, 'stress'),
    });
    expect(await comparison.check()).toContain('for stress');
    comparison.record();
    for (const overrides of [
      {
        [`show ${baseline}:${CAPTURE_PRODUCER}`]: mockCaptureInventory([
          COMPARISON_SPEC,
          duplicate,
        ]),
      },
      { [`ls-tree -r --name-only -z ${baseline}`]: { code: 0, stdout: '', stderr: '' } },
    ]) {
      expect(await comparison.check([UI_PATH], overrides)).toContain('unavailable or ambiguous');
    }
  } finally {
    comparison.cleanup();
  }
});

test('reads the hosted producer’s showcase, stress and combined selections as committed data', () => {
  const producer = readFileSync(CAPTURE_PRODUCER, 'utf8');
  const inventory = captureInventory(producer);
  for (const mode of ['showcase', 'stress', 'both'] as const) {
    const parsed = parseCaptureArguments(['--out', 'capture', '--scheme', 'light', '--data', mode]);
    if (typeof parsed === 'string') throw new Error(parsed);
    expect(inventory[mode]).toEqual([...parsed.specifications]);
  }
  for (const invalid of [
    producer.replace('const SHOWCASE_SPECIFICATIONS', 'const NOT_THE_INVENTORY'),
    producer.replace(
      'const SHOWCASE_SPECIFICATIONS = [',
      'const SHOWCASE_SPECIFICATIONS = [...other,',
    ),
    producer + '\nconst SHOWCASE_SPECIFICATIONS = [];',
    producer + '\nconst incomplete = [',
  ]) {
    expect(() => captureInventory(invalid)).toThrow();
  }
});

// spawn-free: the current committed tree stands in for the pinned reproducers' route and capture map.
test('keeps Memory and Reviews visual selections smaller than their behavioral plans', () => {
  const application = 'applications/interborough';
  const paths = new Set(
    [...new Bun.Glob('**/*').scanSync('.')].filter((path) => !path.startsWith('node_modules/')),
  );
  const context = {
    paths,
    knownSlugs: new Set<string>(),
    read: (path: string) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    selectUnitTests: () => [],
  };
  const memory = `${application}/src/routes/agents/agent-memory.svelte`;
  const behavioral = computeEvidencePlan([memory], context);
  const visual = computeVisualEvidencePlan([memory], context);
  const compared = visual.comparisons.map(({ specification }) => specification);
  // Both plans grow as specifications are added, so only how they relate is fixed.
  expect(compared.filter((name) => !behavioral.e2e_specs.includes(name))).toEqual([]);
  expect(behavioral.e2e_specs.length).toBeGreaterThan(compared.length);
  expect(visual.comparisons).toEqual([
    // It captures the `/agents` list, which shares the Memory page's route directory.
    { specification: 'tests/e2e/00-showcase.spec.ts', reason: 'route-consumer' },
    { specification: 'tests/e2e/agent-payer-states.spec.ts', reason: 'route-consumer' },
    { specification: 'tests/e2e/agents-reviews-design-states.spec.ts', reason: 'route-consumer' },
  ]);
  expect(visual.comparisons.map(({ specification }) => specification)).not.toContain(
    'tests/e2e/chat-sharing.spec.ts',
  );
  expect(visual.comparisons.map(({ specification }) => specification)).not.toContain(
    'tests/e2e/hooks.spec.ts',
  );
  expect(visual.comparisons.map(({ specification }) => specification)).not.toContain(
    'tests/e2e/health-audit.spec.ts',
  );
  expect(visual.comparisons.map(({ specification }) => specification)).not.toContain(
    'tests/e2e/capabilities-states.spec.ts',
  );
  expect(
    computeVisualEvidencePlan(
      [`${application}/tests/e2e/agents-reviews-design-states.spec.ts`],
      context,
    ).comparisons,
  ).toEqual([
    { specification: 'tests/e2e/agents-reviews-design-states.spec.ts', reason: 'changed-capture' },
  ]);
});

// spawn-free: read planner inputs in process and supply synthetic paired Git and GitHub receipts.
test('lands the real Health visual plan without importing behavioral-only specifications', async () => {
  const comparison = withComparisonArtifacts();
  const application = 'applications/interborough';
  const path = `${application}/src/routes/health/index.svelte`;
  const routes = `${application}/src/application/routes.ts`;
  const { baseline, head } = comparison;
  const specs = [...new Bun.Glob('tests/{e2e,panels}/**/*.spec.ts').scanSync(application)].map(
    (spec) => `${application}/${spec}`,
  );
  const sources = new Map(
    [...specs, path, routes, CAPTURE_PRODUCER].map(
      (file) => [file, readFileSync(file, 'utf8')] as const,
    ),
  );
  const plan = computeEvidencePlan([path], {
    paths: new Set(sources.keys()),
    knownSlugs: new Set(),
    read: (file) => sources.get(file),
    selectUnitTests: () => [],
  });
  const modeBySpec = new Map<string, 'showcase' | 'stress' | 'both'>();
  for (const mode of ['both', 'stress', 'showcase'] as const) {
    const options = parseCaptureArguments([
      '--out',
      'capture',
      '--scheme',
      'light',
      '--data',
      mode,
    ]);
    if (typeof options === 'string') throw new Error(options);
    for (const spec of options.specifications) {
      const basename = spec.split('/').at(-1);
      if (options.specifications.filter((name) => name.split('/').at(-1) === basename).length === 1)
        modeBySpec.set(`${application}/${spec}`, mode);
    }
  }
  const planned = plan.visual_comparisons.map(
    ({ specification }) => `${application}/${specification}`,
  );
  const selected = planned.filter((spec) => modeBySpec.has(spec));
  expect(selected).toContain(`${application}/tests/e2e/health-overview.spec.ts`);
  expect(plan.e2e_specs).toContain('tests/e2e/health-live.spec.ts');
  expect(planned).not.toContain(`${application}/tests/e2e/health-live.spec.ts`);
  const answer = (stdout: string) => ({ code: 0, stdout, stderr: '' });
  const tree = answer([...sources.keys()].join('\0') + '\0');
  const overrides = {
    ...Object.fromEntries(
      [...sources].map(([file, source]) => [`show ${head}:${file}`, answer(source)]),
    ),
    [`show ${baseline}:${CAPTURE_PRODUCER}`]: answer(readFileSync(CAPTURE_PRODUCER, 'utf8')),
    [`ls-tree -r --name-only -z ${head}`]: tree,
    [`ls-tree -r --name-only -z ${baseline}`]: tree,
  };
  const scopeFor = (spec: string) =>
    captureScope(baseline, head, [path], spec, modeBySpec.get(spec));
  try {
    const additionalCaptures = join(comparison.directory, 'captures.json');
    const members = selected
      .filter((spec) => spec !== COMPARISON_OTHER_SPEC)
      .map((spec, index) => {
        const directory = mkdtempSync(join(comparison.directory, `spec-${index}-`));
        const diff = join(directory, 'diff-report.json');
        comparison.writeJson(diff, unchangedReport(baseline, head, spec));
        const scope = JSON.stringify({
          ...scopeFor(spec),
          reportDigest: comparisonDigest(readFileSync(diff)),
        });
        writeFileSync(join(directory, 'scope.json'), scope);
        return {
          spec,
          diff,
          digest: comparisonDigest(Buffer.from(scope)),
        };
      });
    const record = (captures: typeof members) => {
      comparison.writeJson(
        additionalCaptures,
        captures.map(({ diff }) => ({ diff })),
      );
      comparison.record({ selected: scopeFor(COMPARISON_OTHER_SPEC), additionalCaptures });
    };
    const [omitted, ...remaining] = members;
    if (omitted === undefined) throw new Error('Expected a selectable Health visual spec');
    record(remaining);
    const missingCapture = await comparison.check([path], overrides);
    expect(missingCapture).toContain('missing required capture');
    expect(missingCapture).toContain(omitted.spec);
    record(members);
    expect(await comparison.check([path], overrides)).toBeUndefined();
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test.each([
  [SHARED_PATHS[0]!, true],
  ['components/core/src/components/button/button.svelte', false],
] as const)(
  'requires exact, nonempty and symmetric fixture evidence for %s',
  async (path, shared) => {
    const comparison = withComparisonArtifacts();
    try {
      const { baseline, head } = comparison;
      const paths = [path];
      const selected = captureScope(baseline, head, paths);
      const slug = 'button';
      const run = (sha: string) => ({
        sha,
        exitCode: 0,
        shards: 6,
        requestedScope: slug,
        componentScope: slug,
        imageCount: 1,
        chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
      });
      const renders = { before: run(baseline), after: run(head) };
      const report = {
        ...unchangedReport(baseline, head, 'button/primary.png'),
        repeatEvidence: { status: 'stable', renders, affected: [] },
        screens: [{ viewport: 'button/primary.png', status: 'unchanged', component: slug }],
        scope: {
          changedInterfacePaths: paths,
          selectedSpecifications: [],
          fixtureComponentSlugs: [slug],
          armComponentSlugs: { before: [slug], after: [slug] },
          renders: { before: run(baseline), after: run(head) },
        },
      };
      const tree = {
        code: 0,
        stdout: [path, COMPARISON_SPEC, BUTTON_FIXTURE, ACCORDION_FIXTURE].join('\0'),
        stderr: '',
      };
      const overrides = {
        [`merge-base ${baseline} ${head}`]: { code: 0, stdout: baseline, stderr: '' },
        [`ls-tree -r --name-only -z ${head}`]: tree,
        [`ls-tree -r --name-only -z ${baseline}`]: tree,
        ...fixtureBatch(baseline, {
          [BUTTON_FIXTURE]: VALID_FIXTURE,
          [ACCORDION_FIXTURE]: VALID_FIXTURE,
        }),
        ...fixtureBatch(head, {
          [BUTTON_FIXTURE]: VALID_FIXTURE,
          [ACCORDION_FIXTURE]: VALID_FIXTURE,
        }),
      };
      const review = (witnesses: Record<string, string[]>, fields: object = {}) =>
        comparison.writeJson(comparison.output('comparison-review.json'), {
          head,
          captureScopeDigests: [
            comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
          ],
          witnesses: { [path]: [COMPARISON_SPEC] },
          fixtureWitnesses: witnesses,
          fixtureReportDigest: existsSync(comparison.output('fixture-diff.json'))
            ? comparisonDigest(readFileSync(comparison.output('fixture-diff.json')))
            : undefined,
          ...fields,
        });
      comparison.record({ selected });
      review({ [path]: [slug] });
      expect(await comparison.check(paths, overrides)).toContain(
        'require a focused fixture comparison',
      );
      comparison.record({ selected, fixture: true, fixtureData: report });
      review({ [path]: [slug] });
      expect(await comparison.check(paths, overrides)).toBeUndefined();
      if (shared) {
        review({});
        expect(await comparison.check(paths, overrides)).toContain('every shared component path');
        review({ [path]: ['unrelated'] });
        expect(await comparison.check(paths, overrides)).toContain(
          'does not match the evidence plan',
        );
      } else {
        const unrelated = 'accordion';
        const unrelatedRun = (sha: string) => ({
          ...run(sha),
          requestedScope: unrelated,
          componentScope: unrelated,
        });
        const unrelatedRenders = { before: unrelatedRun(baseline), after: unrelatedRun(head) };
        const unrelatedReport = {
          ...report,
          repeatEvidence: { ...report.repeatEvidence, renders: unrelatedRenders },
          screens: [
            { viewport: 'accordion/primary.png', status: 'unchanged', component: unrelated },
          ],
          scope: {
            ...report.scope,
            fixtureComponentSlugs: [unrelated],
            armComponentSlugs: { before: [unrelated], after: [unrelated] },
            renders: unrelatedRenders,
          },
        };
        comparison.record({ selected, fixture: true, fixtureData: unrelatedReport });
        review({});
        expect(await comparison.check(paths, overrides)).toContain(
          'does not match the evidence plan',
        );
      }

      const viewport = 'button/primary.png';
      const affected = [
        { arm: 'before', viewport },
        { arm: 'after', viewport },
      ];
      const drift = {
        status: 'review-required',
        renders,
        affected: affected.map((image) => ({
          ...image,
          changedPixels: 1,
          ratio: 1,
          boundingBox: { x: 0, y: 0, width: 1, height: 1 },
          digests: { primary: '1'.repeat(64), repeat: '2'.repeat(64), diff: '3'.repeat(64) },
        })),
      };
      const driftReport = { ...report, repeatEvidence: drift };
      const witnesses = shared ? { [path]: [slug] } : {};
      const approve = { fixtureDrift: { verdict: 'approved', affected } };
      comparison.record({ selected, fixture: true, fixtureData: driftReport });
      review(witnesses);
      expect(await comparison.check(paths, overrides)).toContain('fixture drift');
      for (const fields of [
        { ...approve, fixtureReportDigest: 'f'.repeat(64) },
        { ...approve, head: 'f'.repeat(40) },
        { fixtureDrift: { verdict: 'regressed', affected } },
        { fixtureDrift: { verdict: 'approved', affected: affected.slice(1) } },
      ]) {
        review(witnesses, fields);
        expect(await comparison.check(paths, overrides)).toContain('comparison review');
      }
      review(witnesses, approve);
      expect(await comparison.check(paths, overrides)).toBeUndefined();

      const changed = {
        ...driftReport,
        counts: { ...report.counts, changed: 1, unchanged: 0 },
        screens: [{ ...report.screens[0]!, status: 'changed' }],
      };
      comparison.record({
        selected,
        fixture: true,
        fixtureData: changed,
        fixtureVerdicts: `${viewport} | regressed | The component shrank.\n`,
      });
      review(witnesses, approve);
      expect(await comparison.check(paths, overrides)).toContain(`fixture regressed: ${viewport}`);

      for (const fixtureData of [
        { ...report, repeatEvidence: undefined },
        { ...driftReport, repeatEvidence: { ...drift, status: 'stable' } },
        {
          ...driftReport,
          repeatEvidence: { ...drift, renders: { before: run(head), after: run(head) } },
        },
        {
          ...driftReport,
          repeatEvidence: {
            ...drift,
            affected: [{ ...drift.affected[0]!, viewport: 'button/other.png' }],
          },
        },
        {
          ...driftReport,
          repeatEvidence: {
            ...drift,
            affected: [{ ...drift.affected[0]!, digests: { primary: 'invalid' } }],
          },
        },
      ]) {
        comparison.record({ selected, fixture: true, fixtureData });
        review(witnesses, approve);
        expect(await comparison.check(paths, overrides)).toContain('fixture repeat');
      }

      const refusals: [typeof report, string][] = [
        [
          { ...report, scope: { ...report.scope, changedInterfacePaths: [] } },
          'paths do not match',
        ],
        [
          { ...report, screens: [], counts: { ...report.counts, unchanged: 0 } },
          'empty comparison',
        ],
        [
          {
            ...report,
            scope: {
              ...report.scope,
              renders: {
                before: run(baseline),
                after: {
                  ...run(head),
                  componentScope: 'unrelated',
                },
              },
            },
          },
          'asymmetric',
        ],
      ];
      for (const [fixtureData, reason] of refusals) {
        comparison.record({ selected, fixture: true, fixtureData });
        review({ [path]: [slug] });
        expect(await comparison.check(paths, overrides)).toContain(reason);
      }
      comparison.record({ selected, fixture: true, fixtureData: report });
      review({ [path]: [slug] });
      expect(
        await comparison.check(paths, {
          ...overrides,
          [`merge-base ${baseline} ${head}`]: { code: 0, stdout: 'f'.repeat(40), stderr: '' },
        }),
      ).toContain('exact head and merge base');
    } finally {
      comparison.cleanup();
    }
  },
);

// A changed component path is witnessed by the fixture review, by a capture, or by both (owner
// decision, 2026-12-16, COR-3158), and a fixture witness is bound to the verified fixture report.
// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('witnesses a changed component by the fixture review, a capture, or both, and binds a fixture witness to the report', async () => {
  const comparison = withComparisonArtifacts();
  try {
    const { baseline, head } = comparison;
    const path = 'components/core/src/components/data-grid/_internal/column-model.svelte.ts';
    const paths = [path];
    const slug = 'data-grid';
    const selected = captureScope(baseline, head, paths);
    const run = (sha: string) => ({
      sha,
      exitCode: 0,
      shards: 6,
      requestedScope: slug,
      componentScope: slug,
      imageCount: 1,
      chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
    });
    const renders = { before: run(baseline), after: run(head) };
    const report = {
      ...unchangedReport(baseline, head, `${slug}/primary.png`),
      repeatEvidence: { status: 'stable', renders, affected: [] },
      screens: [{ viewport: `${slug}/primary.png`, status: 'unchanged', component: slug }],
      scope: {
        changedInterfacePaths: paths,
        selectedSpecifications: [],
        fixtureComponentSlugs: [slug],
        armComponentSlugs: { before: [slug], after: [slug] },
        renders,
      },
    };
    const tree = {
      code: 0,
      stdout: [path, COMPARISON_SPEC, DATA_GRID_FIXTURE].join('\0'),
      stderr: '',
    };
    const base = {
      [`merge-base ${baseline} ${head}`]: { code: 0, stdout: baseline, stderr: '' },
      [`ls-tree -r --name-only -z ${head}`]: tree,
      [`ls-tree -r --name-only -z ${baseline}`]: tree,
      ...fixtureBatch(baseline, { [DATA_GRID_FIXTURE]: VALID_FIXTURE }),
      ...fixtureBatch(head, { [DATA_GRID_FIXTURE]: VALID_FIXTURE }),
    };
    const check = (overrides = base) => comparison.check(paths, overrides);
    comparison.record({ selected, fixture: true, fixtureData: report });
    const review = (fields: object) =>
      comparison.writeJson(comparison.output('comparison-review.json'), {
        head,
        captureScopeDigests: [
          comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
        ],
        fixtureReportDigest: comparisonDigest(readFileSync(comparison.output('fixture-diff.json'))),
        witnesses: {},
        ...fields,
      });
    const fixtureWitnesses = { [path]: [slug] };

    const capture = { witnesses: { [path]: [COMPARISON_SPEC] } };

    // The fixture witness alone, the capture witness alone, and both, each witness the path.
    review({ fixtureWitnesses });
    expect(await check()).toBeUndefined();
    review(capture);
    expect(await check()).toBeUndefined();
    review({ ...capture, fixtureWitnesses });
    expect(await check()).toBeUndefined();
    // Neither review names it.
    review({});
    expect(await check()).toContain('must name witnesses for every unresolved interface path');
    review({ fixtureWitnesses: {} });
    expect(await check()).toContain('must name witnesses for every unresolved interface path');
    // The fixture witness is bound to the verified fixture report and its head.
    review({ fixtureWitnesses, fixtureReportDigest: 'f'.repeat(64) });
    expect(await check()).toContain('does not match the head and report');
    review({ fixtureWitnesses, head: 'f'.repeat(40) });
    expect(await check()).toContain('comparison review');
    // Even beside a capture witness, a fixture witness is held to the report.
    review({ ...capture, fixtureWitnesses, fixtureReportDigest: 'f'.repeat(64) });
    expect(await check()).toContain('does not match the head and report');
    // A malformed fixture field is refused, never skipped, so a named witness is always bound.
    for (const malformed of [{ fixtureDrift: {} }, { fixtureReportDigest: 5 }]) {
      review({ fixtureWitnesses, ...malformed });
      expect(await check()).toContain('does not match the head and report');
    }
    // It names a selected fixture only, and no path the Git diff does not change.
    review({ fixtureWitnesses: { [path]: ['accordion'] } });
    expect(await check()).toContain('does not match the evidence plan');
    review({
      fixtureWitnesses: { ...fixtureWitnesses, 'components/core/src/tokens/x.ts': [slug] },
    });
    expect(await check()).toContain('not a changed component interface path');
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: fixture declarations and comparison metadata come from the in-process landing runner.
test.each([
  [true, false],
  [false, false],
  [true, true],
  [false, true],
  // The button is exactly moved, not edited: the gate asks a witness for the edited component only.
  [true, 'moved'],
  [false, 'moved'],
] as const)('lands reviewed structural evidence (added=%s, mixed=%s)', async (added, mixed) => {
  const comparison = withComparisonArtifacts();
  try {
    const { baseline, head } = comparison;
    const slug = 'segmented-control';
    const component = `components/core/src/components/${slug}/`;
    const fixturePath = `${component}${slug}-fixtures.ts`;
    const moved = mixed === 'moved';
    const button = 'components/core/src/components/button/button.svelte';
    const buttonMoved = 'components/core/src/components/button/button-moved.svelte';
    const paths = [
      mixed ? `${component}${slug}.svelte` : fixturePath,
      ...(mixed && !moved ? [button] : []),
    ].toSorted();
    // The Git diff lists both sides of the move, which the gate leaves out of the interface paths.
    const diffPaths = moved ? [...paths, button, buttonMoved].toSorted() : paths;
    const status = added ? 'added' : 'removed';
    const viewport = `${slug}/primary.png`;
    const selected = captureScope(baseline, head, paths);
    const common = mixed && !moved ? ['button'] : [];
    const fixtureComponentSlugs = [...common, slug];
    const run = (sha: string, scope: string[]) =>
      scope.length === 0
        ? { sha, absent: true, imageCount: 0 }
        : {
            sha,
            exitCode: 0,
            shards: 6,
            requestedScope: scope.join(','),
            componentScope: scope.join(','),
            imageCount: scope.length,
            chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
          };
    const armComponentSlugs = {
      before: added ? common : fixtureComponentSlugs,
      after: added ? fixtureComponentSlugs : common,
    };
    const renders = {
      before: run(baseline, armComponentSlugs.before),
      after: run(head, armComponentSlugs.after),
    };
    const report = {
      beforeSha: baseline,
      afterSha: head,
      counts: {
        unchanged: common.length,
        changed: 0,
        added: Number(added),
        removed: Number(!added),
        resized: 0,
      },
      screens: [
        ...common.map((component) => ({
          component,
          viewport: `${component}/primary.png`,
          status: 'unchanged',
        })),
        { component: slug, viewport, status },
      ],
      scope: {
        changedInterfacePaths: paths,
        selectedSpecifications: [],
        fixtureComponentSlugs,
        armComponentSlugs,
        renders,
      },
      repeatEvidence: { status: 'stable', renders, affected: [] },
    };
    const tree = (hasFixtureFile: boolean) => ({
      code: 0,
      stdout: [COMPARISON_SPEC, BUTTON_FIXTURE, ...(hasFixtureFile ? [fixturePath] : [])].join(
        '\0',
      ),
      stderr: '',
    });
    const fixtureSources = (hasFixture: boolean) => ({
      [BUTTON_FIXTURE]: VALID_FIXTURE,
      ...(hasFixture || !mixed
        ? { [fixturePath]: hasFixture ? VALID_FIXTURE : "export const helper = 'Café';" }
        : {}),
    });
    const names = (list: string[]) => ({
      code: 0,
      stdout: list.map((entry) => `${entry}\0`).join(''),
      stderr: '',
    });
    const overrides = {
      ...(moved
        ? {
            ...changedAnswer(baseline, head, diffPaths, [[button, buttonMoved]]),
            [`diff --name-only -z --no-renames ${baseline} ${head}`]: names(diffPaths),
          }
        : {}),
      [`merge-base ${baseline} ${head}`]: { code: 0, stdout: baseline, stderr: '' },
      [`ls-tree -r --name-only -z ${head}`]: tree(added || !mixed),
      [`ls-tree -r --name-only -z ${baseline}`]: tree(!added || !mixed),
      ...fixtureBatch(baseline, fixtureSources(!added)),
      ...fixtureBatch(head, fixtureSources(added)),
    };
    const options = { selected, fixture: true, fixtureData: report };
    const withoutVerdict = comparison.tryRecord(options);
    expect(withoutVerdict.code).toBe(1);
    expect(withoutVerdict.output).toContain(`missing verdict for ${viewport}`);
    const record = (fixtureData = report, verdict = 'same') =>
      comparison.record({
        ...options,
        fixtureData,
        fixtureVerdicts: `${viewport} | ${verdict} | Reviewed the ${status} fixture.\n`,
      });
    record(report, 'regressed');
    expect(await comparison.check(paths, overrides)).toContain(`fixture regressed: ${viewport}`);
    record();
    comparison.writeJson(comparison.output('comparison-review.json'), {
      head,
      captureScopeDigests: [
        comparisonDigest(readFileSync(comparison.output('capture-scope.json'))),
      ],
      witnesses: Object.fromEntries(paths.map((path) => [path, [COMPARISON_SPEC]])),
    });
    expect(await comparison.check(paths, overrides)).toBeUndefined();

    const missingArm = added ? 'before' : 'after';
    const presentArm = added ? 'after' : 'before';
    const omittedRevision = added ? baseline : head;
    expect(
      await comparison.check(paths, {
        ...overrides,
        [`ls-tree -r --name-only -z ${omittedRevision}`]: tree(true),
        ...fixtureBatch(omittedRevision, fixtureSources(true)),
      }),
    ).toContain(`does not match the ${missingArm} Git tree`);
    record({
      ...report,
      scope: { ...report.scope, armComponentSlugs: { ...armComponentSlugs, [presentArm]: common } },
    });
    expect(await comparison.check(paths, overrides)).toContain(
      `does not match the ${presentArm} Git tree`,
    );

    record({
      ...report,
      repeatEvidence: {
        ...report.repeatEvidence,
        renders: { ...renders, [presentArm]: run(added ? head : baseline, common) },
      },
    });
    expect(await comparison.check(paths, overrides)).toContain('repeat receipt does not match');
    record({
      ...report,
      scope: {
        ...report.scope,
        renders: { ...renders, [presentArm]: { ...renders[presentArm], exitCode: 1 } },
      },
    });
    expect(await comparison.check(paths, overrides)).toContain('missing scope');
  } finally {
    comparison.cleanup();
  }
});
