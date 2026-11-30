import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ciEvidenceRequestKey, type CiEvidenceRequest } from './ci-evidence.ts';
import { batchVerificationPlanDigest } from './delivery-completion.ts';
import type { LoadedDeliveryVerification } from './delivery-verification.ts';
import { comparisonDigest, designVerdictPath, run as recordVerdict } from './design-verdict.ts';
import { createExecutionStateStore } from './execution-state.ts';
import {
  captureScope,
  changedAnswer,
  COMPARISON_OTHER_SPEC,
  COMPARISON_PANEL_SPEC,
  COMPARISON_SPEC,
  comparisonAnswers,
  jobsAnswer,
  landingIdentity,
  runsAnswer,
  unchangedReport,
} from './landing-evidence.test-support.ts';
import { validateLandingEvidence } from './landing-evidence.ts';
import type { Runner, RunnerResult } from './process-runner.ts';
import { assignmentVersion, createVerificationPlan, type Assignment } from './verification-plan.ts';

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
  workspaces: 'success',
  tests: 'success',
  'tests-slow': 'success',
  browser: 'success',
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
  const runner: Runner = (command) =>
    answers[command.slice(1).join(' ')] ?? { code: 1, stdout: '', stderr: 'unexpected command' };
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
const SHARED_PATHS = ['components/cinder/src/button.ts', 'components/cinder/src/input.ts'];

function withComparisonArtifacts() {
  const { request, state } = loadedVerification();
  const prefix = designVerdictPath(state.stateDirectory, request.revision).replace(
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
  const head = request.revision;
  const unchanged = unchangedReport(baseline, head);
  const scope = captureScope(baseline, head, [UI_PATH]);
  const output = (suffix: string) => `${prefix}.${suffix}`;
  const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value));
  function record({
    captured = unchanged,
    selected = scope,
    verdicts = '',
    fixture = false,
    fixtureBefore = baseline,
    additionalCaptures = undefined as string | undefined,
  } = {}) {
    writeJson(report, captured);
    writeJson(scopePath, selected);
    writeFileSync(screens, verdicts);
    writeJson(fixtureReport, unchangedReport(fixtureBefore, head));
    writeFileSync(fixtureScreens, '');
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
    writeFileSync(comparison.output('capture-scope.json'), '{}');
    expect(await comparison.check()).toContain('mismatched capture scope');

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
    comparison.record({
      selected: { ...comparison.scope, renders: { ...comparison.scope.renders, after: [] } },
    });
    expect(await comparison.check()).toContain('after renders do not match the selection');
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
    expect(await comparison.check(SHARED_PATHS)).toContain('every shared interface path');
    comparison.writeJson(file, {
      ...receipt,
      witnesses: { ...receipt.witnesses, [first]: [COMPARISON_OTHER_SPEC] },
    });
    expect(await comparison.check(SHARED_PATHS)).toContain('outside the capture selection');
    comparison.writeJson(file, receipt);
    expect(await comparison.check(SHARED_PATHS)).toBeUndefined();
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the fixture supplies a Git/GitHub runner stub and an explicit verdict state directory.
test('lands a producer-supported panel capture with reviewed shared-path witnesses', async () => {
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
    expect(await comparison.check(SHARED_PATHS)).toBeUndefined();
  } finally {
    comparison.cleanup();
  }
});

// spawn-free: the recorder runs in process and the fixture supplies Git and GitHub observations.
test('requires both single-spec capture artifacts for a health route change', async () => {
  const comparison = withComparisonArtifacts();
  const paths = ['applications/interborough/src/routes/health/index.svelte'];
  const states = 'applications/interborough/tests/e2e/health-states.spec.ts';
  const routes = 'applications/interborough/src/app/routes.ts';
  const { baseline, head } = comparison;
  const selected = captureScope(baseline, head, paths, COMPARISON_OTHER_SPEC);
  const secondScope = captureScope(baseline, head, paths, states);
  const overrides = {
    [`show ${head}:${routes}`]: {
      code: 0,
      stdout: "pattern: '/health', load: () => import('../routes/health/index.svelte'),",
      stderr: '',
    },
    [`show ${head}:${states}`]: { code: 0, stdout: "page.goto('/health')", stderr: '' },
    [`ls-tree -r --name-only -z ${head}`]: {
      code: 0,
      stdout: [...paths, routes, COMPARISON_OTHER_SPEC, states].join('\0') + '\0',
      stderr: '',
    },
  };
  const second = join(comparison.directory, 'second');
  const report = join(second, 'diff-report.json');
  const screens = join(second, 'verdicts.txt');
  const scope = join(second, 'scope.json');
  const additionalCaptures = join(comparison.directory, 'captures.json');
  try {
    mkdirSync(second);
    comparison.writeJson(additionalCaptures, [
      { diff: 'second/diff-report.json', screens: 'second/verdicts.txt' },
    ]);
    comparison.writeJson(report, comparison.unchanged);
    comparison.writeJson(scope, secondScope);
    writeFileSync(screens, '');
    comparison.record({ selected });
    expect(await comparison.check(paths, overrides)).toContain('do not match the evidence plan');

    comparison.record({ selected, additionalCaptures });
    expect(await comparison.check(paths, overrides)).toBeUndefined();
    const bundle = comparison.output('additional-captures.json');
    const members = JSON.parse(readFileSync(bundle, 'utf8'));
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
    comparison.writeJson(report, comparison.unchanged);
    comparison.writeJson(scope, { ...secondScope, renders: { ...secondScope.renders, after: [] } });
    expect(comparison.tryRecord({ selected, additionalCaptures }).output).toContain(
      'after renders',
    );

    comparison.writeJson(scope, secondScope);
    comparison.writeJson(report, {
      ...comparison.unchanged,
      counts: { ...comparison.unchanged.counts, unchanged: 0, changed: 1 },
      screens: [{ viewport: 'health-states', status: 'changed' }],
    });
    writeFileSync(screens, 'health-states | regressed | missing state\n');
    comparison.record({ selected, additionalCaptures });
    expect(await comparison.check(paths, overrides)).toContain(
      'additional capture 1 regressed: health-states',
    );

    const sharedPaths = [...paths, SHARED_PATHS[0]!].toSorted();
    const primaryShared = captureScope(baseline, head, sharedPaths, COMPARISON_OTHER_SPEC);
    comparison.writeJson(scope, captureScope(baseline, head, sharedPaths, states));
    comparison.writeJson(report, comparison.unchanged);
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
    expect(await comparison.check(sharedPaths, overrides)).toBeUndefined();

    comparison.record({ selected });
    expect(await comparison.check(paths, overrides)).toContain('do not match the evidence plan');
    expect(() => readFileSync(bundle)).toThrow();
  } finally {
    comparison.cleanup();
  }
});
