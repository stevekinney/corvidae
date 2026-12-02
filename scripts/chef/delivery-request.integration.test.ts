import { expect } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { rejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import { candidatePreflight, PREFLIGHT_DEADLINE_MILLISECONDS } from './candidate-preflight.ts';
import type { CiEvidenceProvider, CiEvidenceRequest, CiEvidenceRun } from './ci-evidence.ts';
import { branchRunner, MERGE_TREE } from './deliver.test-support.ts';
import {
  batchVerificationPlanDigest,
  readDeliveryRequest,
  type DeliveryMember,
} from './delivery-completion.ts';
import {
  check,
  EVIDENCE_JOB,
  prepare,
  run,
  UsageError,
  type CheckDependencies,
  type PrepareDependencies,
  type PrepareOptions,
  type PrepareResult,
} from './delivery-request.ts';
import {
  loadDeliveryVerification,
  validateDeliveryCiEvidence,
  validateDeliveryVerification,
  type DeliveryVerificationDependencies,
} from './delivery-verification.ts';
import { directMerge } from './direct-merge.ts';
import {
  acquireDispatch,
  cancelDispatch,
  createExecutionStateStore,
  readExecutionSnapshot,
  type ExecutionStateStore,
} from './execution-state.ts';
import { GitHubRateLimitError } from './github-rate-limit.ts';
import {
  changedAnswer,
  greenLandingAnswers,
  jobsAnswer,
  LANDING_RUN_ID,
  landingRun,
  runsAnswer,
} from './landing-evidence.test-support.ts';
import { validateLandingEvidence } from './landing-evidence.ts';
import type { Runner, RunnerResult } from './process-runner.ts';
import { REMOTE_GIT_DEADLINE_MILLISECONDS } from './remote-git.ts';
import { createScenarios } from './scenario.test-support.ts';
import { dispatchVerificationRun } from './targeted-run.ts';
import {
  assignmentVersion,
  computeEvidencePlan,
  digest,
  type Assignment,
} from './verification-plan.ts';

const HEAD = 'a'.repeat(40);
const BASE = 'c'.repeat(40);
const NOW = Date.parse('2026-11-20T12:00:00Z');
const TREE = '1'.repeat(40);
const BRANCH = 'cor-9-widgets';
const RUNNER_NAME = 'GitHub Actions 7';
const REPOSITORY = 'acme/widgets';

const reply = (stdout = '', code = 0, stderr = ''): RunnerResult => ({ code, stdout, stderr });

let sandbox: string;

// Every scenario starts processes (the execution state asks `ps` for a start time), so each runs
// at module scope, off Bun's per-test clock.
const scenarios = createScenarios({
  setUp: () => {
    const scratch = join(process.cwd(), 'tmp/chef/delivery-request-tests');
    mkdirSync(scratch, { recursive: true });
    sandbox = mkdtempSync(join(scratch, 'case-'));
    mkdirSync(join(sandbox, 'worktree'));
  },
  tearDown: () => {
    rmSync(sandbox, { recursive: true, force: true });
  },
});

/** A Linear assignment as `brief.ts` reads it: criteria from the issue, no `merge` action yet. */
function assignmentFor(identifier: string, criteria: string[]): Assignment {
  const assignment: Assignment = {
    version: assignmentVersion,
    identity: { identifier, revision: 'fixture', repository: REPOSITORY, base: BASE, digest: '' },
    criteria: criteria.map((id) => ({ id, text: `${id} of ${identifier}` })),
    ownedPaths: ['a.ts'],
    exclusions: [],
    dependencies: [],
    sourceReferences: [],
    designRows: [],
    deliveryBoundary: 'Push the assigned branch and report to the coordinator.',
    allowedConsequentialActions: ['edit assigned paths', 'commit'],
    classification: 'behavior',
  };
  assignment.identity.digest = digest(
    JSON.stringify({ ...assignment, identity: { ...assignment.identity, digest: undefined } }),
  );
  return assignment;
}

/** Every `git` and `gh` answer a prepare and a green check read, keyed by the command without its program. */
function answers(extra: Record<string, RunnerResult> = {}): Record<string, RunnerResult> {
  return {
    'rev-parse HEAD': reply(`${HEAD}\n`),
    '-c core.fsmonitor=false status --porcelain': reply(),
    [`api repos/${REPOSITORY}/git/ref/heads/${BRANCH}`]: reply(
      JSON.stringify({ object: { sha: HEAD } }),
    ),
    [`merge-base --is-ancestor ${BASE} ${HEAD}`]: reply(),
    [`merge-tree --write-tree ${BASE} ${HEAD}`]: reply(`${TREE}\n`),
    [`rev-parse ${HEAD}^{tree}`]: reply(`${TREE}\n`),
    [`diff --name-only --diff-filter=d ${BASE}...${HEAD}`]: reply('a.ts\n'),
    'fetch origin main': reply(),
    'rev-parse refs/remotes/origin/main^{commit}': reply(`${BASE}\n`),
    ...greenLandingAnswers(REPOSITORY, HEAD, BASE),
    ...extra,
  };
}

function runnerOf(table: Record<string, RunnerResult>): { runner: Runner; calls: string[] } {
  const calls: string[] = [];
  const runner: Runner = (command) => {
    const key = command.slice(1).join(' ');
    calls.push(key);
    return table[key] ?? reply('', 1, `unexpected command: ${key}`);
  };
  return { runner, calls };
}

/** The `-f name=value` inputs of a dispatched `gh workflow run`. */
function inputsOf(command: string[]): Record<string, string> {
  const inputs: Record<string, string> = {};
  command.forEach((word, index) => {
    if (word !== '-f') return;
    const [name, ...value] = (command[index + 1] ?? '').split('=');
    inputs[name ?? ''] = value.join('=');
  });
  return inputs;
}

/**
 * The run GitHub would record for a dispatch: its request key, plan digest and base are the ones the
 * dispatched command carried, never the ones the request pins, so a mismatch is not hidden.
 */
function providerFor(command: string[], head = HEAD): Pick<CiEvidenceProvider, 'findRuns'> {
  const inputs = inputsOf(command);
  return {
    async findRuns(identity: CiEvidenceRequest) {
      if (identity.requestKey !== inputs['verification_request']) return [];
      return [
        landingRun(
          identity,
          { base: BASE, revision: head, integrationTree: TREE },
          {
            requestKey: inputs['verification_request'],
            receiptRequestKey: inputs['verification_request'],
            verificationPlanDigest: inputs['verification_plan'],
            base: inputs['verification_base'],
            jobs: [EVIDENCE_JOB, 'Evidence aggregate'],
          },
        ),
      ];
    },
  };
}

function transportFor(): NonNullable<DeliveryVerificationDependencies['transport']> {
  return {
    run: () => ({
      repository: REPOSITORY,
      revision: HEAD,
      status: 'completed',
      conclusion: 'success',
      workflow: 'Main',
      workflowPath: '.github/workflows/main.yml',
      event: 'workflow_dispatch',
      attempt: 1,
    }),
    job: () => ({
      id: 3,
      name: EVIDENCE_JOB,
      status: 'completed',
      conclusion: 'success',
      runtime: RUNNER_NAME,
      inventory: [],
      assertionPassed: null,
    }),
    content: (_revision, _base, inputs) => ({
      integrationTree: TREE,
      relevantInputs: inputs.map((path) => `${path}:${'0'.repeat(64)}`),
    }),
    artifact: () => ({ present: false, expired: false }),
  };
}

interface Harness {
  options: PrepareOptions;
  dependencies: PrepareDependencies;
  state: ExecutionStateStore;
  dispatched: string[][];
  waits: number[];
  prepared: () => Promise<PrepareResult>;
}

async function harness(
  overrides: Partial<PrepareDependencies> = {},
  optionOverrides: Partial<PrepareOptions> = {},
  table: Record<string, RunnerResult> = answers(),
  stateName = 'state',
): Promise<Harness> {
  const state = createExecutionStateStore({
    stateDirectory: join(sandbox, stateName),
    hostId: 'fixture',
  });
  const acquired = await acquireDispatch(state, {
    resource: 'project:p1',
    runId: 'run',
    ownerId: 'linear:run',
  });
  if (!acquired.granted) throw new Error(acquired.reason);
  const dispatched: string[][] = [];
  const waits: number[] = [];
  let observation: unknown[] = [];
  let jobReads = 0;
  const { runner } = runnerOf(table);
  const dependencies: PrepareDependencies = {
    runner,
    repository: REPOSITORY,
    defaultBranch: 'main',
    mainCheckout: sandbox,
    state,
    readAssignments: async () => ({
      assignments: [assignmentFor('COR-1', ['AC1', 'AC2']), assignmentFor('COR-2', ['AC1'])],
      refusals: [],
    }),
    leaseResource: async () => 'project:p1',
    plan: (changed) =>
      computeEvidencePlan(changed, {
        knownSlugs: new Set(),
        paths: new Set(changed),
        read: () => undefined,
        selectUnitTests: () => [],
      }),
    provider: { findRuns: async () => observation as never },
    // The runner of a job is empty until the job starts: the first read finds it queued.
    readJobs: () => [
      { name: EVIDENCE_JOB, runner: jobReads++ === 0 ? '' : RUNNER_NAME, startedAt: 't' },
    ],
    now: () => NOW,
    wait: async (milliseconds) => {
      waits.push(milliseconds);
    },
    preflight: () => {},
    dispatch: (ref, binding, cwd) => {
      const command = dispatchVerificationRun(
        () => reply('https://github.com/acme/widgets/actions/runs/4242\n'),
        ref,
        binding,
        { cwd },
      ).command;
      dispatched.push(command);
      observation = [{ state: 'pending', id: LANDING_RUN_ID, attempt: 1 }];
      return command;
    },
    ...overrides,
  };
  const options: PrepareOptions = {
    branch: BRANCH,
    head: HEAD,
    worktree: join(sandbox, 'worktree'),
    base: BASE,
    run: 'run',
    project: 'Widgets',
    issues: ['COR-1', 'COR-2'],
    route: 'branch',
    track: true,
    close: true,
    leaveOpen: ['COR-2'],
    waitMinutes: 1,
    ...optionOverrides,
  };
  return {
    options,
    dependencies,
    state,
    dispatched,
    waits,
    prepared: () => prepare(options, dependencies),
  };
}

function checkDependencies(
  setup: Harness,
  command: string[],
  table: Record<string, RunnerResult> = answers(),
  provider: Pick<CiEvidenceProvider, 'findRuns'> = providerFor(command),
): CheckDependencies {
  return {
    runner: runnerOf(table).runner,
    defaultBranch: 'main',
    verification: { state: setup.state, transport: transportFor(), ciProvider: provider },
  };
}

scenarios.describe('prepare', () => {
  scenarios.scenario(
    'writes a request that round-trips through the parser and the verification validators',
    async () => {
      const setup = await harness();
      const result = await setup.prepared();

      expect(result.file.startsWith(join(sandbox, 'tmp/chef/requests'))).toBe(true);
      expect(result.digest).toBe(digest(readFileSync(result.file, 'utf8')));
      expect(result).toMatchObject({ runId: LANDING_RUN_ID, dispatched: true, route: 'branch' });
      expect(result.environment).toBe(RUNNER_NAME);
      // The runner of the evidence job is unknown at dispatch: prepare waited for it, once.
      expect(setup.waits).toEqual([10_000]);
      expect(setup.dispatched).toHaveLength(1);

      const request = readDeliveryRequest(result.file, result.digest);
      expect(request).toMatchObject({
        repository: REPOSITORY,
        revision: HEAD,
        base: BASE,
        integrationTree: TREE,
        environment: RUNNER_NAME,
        authority: { resource: 'project:p1', runId: 'run', ownerId: 'linear:run' },
        worktree: join(sandbox, 'worktree'),
      });
      expect(request.members.map((member) => member.assignment.identity.identifier)).toEqual([
        'COR-1',
        'COR-2',
      ]);
      // Tracked and closed by default; --leave-open keeps one tracked and open.
      expect(request.members.map(({ track, requestedClose }) => [track, requestedClose])).toEqual([
        [true, true],
        [true, false],
      ]);
      for (const member of request.members) {
        expect(member.assignment.allowedConsequentialActions).toContain('merge');
        expect(member.plan.invalidatedBy.assignment).toBe(member.assignment.identity.digest);
        expect(member.plan.obligations.map((item) => item.phase)).toEqual(
          member.assignment.criteria.map(() => 'pre-integration'),
        );
        expect(member.providerRuns.map((item) => item.id)).toEqual(
          member.assignment.criteria.map(() => LANDING_RUN_ID),
        );
      }

      const loaded = loadDeliveryVerification(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        { state: setup.state },
      );
      expect(
        validateDeliveryVerification(
          loaded,
          {
            repository: REPOSITORY,
            revision: HEAD,
            base: BASE,
            integrationTree: TREE,
            route: 'branch',
            action: 'merge',
          },
          { state: setup.state, transport: transportFor() },
        ),
      ).toBeUndefined();
    },
  );

  scenarios.scenario('refuses changed frozen inputs before retry transport', async () => {
    const setup = await harness();
    await setup.prepared();
    expect(
      String(
        await rejectionOf(
          prepare({ ...setup.options, issues: ['COR-1', 'COR-2', 'COR-3'] }, setup.dependencies),
        ),
      ),
    ).toContain('assignments read do not match');
    expect(setup.dispatched).toHaveLength(1);
  });

  scenarios.scenario(
    'dispatches the inputs landing binds: the request key, the batch plan digest and the base',
    async () => {
      const setup = await harness();
      const result = await setup.prepared();
      const request = readDeliveryRequest(result.file, result.digest);
      const identity = request.ciEvidence?.[0];

      const inputs = inputsOf(setup.dispatched[0] ?? []);
      expect(setup.dispatched[0]?.slice(0, 6)).toEqual([
        'gh',
        'workflow',
        'run',
        'main.yml',
        '--ref',
        BRANCH,
      ]);
      expect(Object.keys(inputs).toSorted()).toEqual([
        'chef_candidate',
        'verification_base',
        'verification_plan',
        'verification_request',
      ]);
      expect(request.ciEvidence).toHaveLength(1);
      expect(identity).toMatchObject({
        event: 'workflow_dispatch',
        workflowPath: '.github/workflows/main.yml',
        workflowRevision: HEAD,
        candidate: HEAD,
        integrationTree: TREE,
      });
      expect(inputs['verification_request']).toBe(identity?.requestKey ?? '');
      expect(inputs['verification_plan']).toBe(batchVerificationPlanDigest(request.members));
      expect(inputs['verification_plan']).toBe(identity?.verificationPlanDigest ?? '');
      expect(inputs['verification_base']).toBe(BASE);
      expect(inputs['chef_candidate']).toBe(HEAD);

      // landing-evidence binds a run built only from those inputs, and nothing else.
      for (const route of ['branch', 'pull-request'] as const) {
        // Each route stands for a separate host: its own requests directory and its own GitHub.
        const mainCheckout = join(sandbox, `main-${route}`);
        mkdirSync(mainCheckout, { recursive: true });
        const routed = await harness({ mainCheckout }, { route }, answers(), `state-${route}`);
        const prepared = await routed.prepared();
        const problems = await check(
          {
            file: prepared.file,
            digest: prepared.digest,
            stateDirectory: routed.state.stateDirectory,
          },
          checkDependencies(routed, routed.dispatched[0] ?? []),
        );
        expect(problems).toEqual([]);
      }
    },
  );

  scenarios.scenario(
    'a second prepare for the same head reuses the run and dispatches nothing',
    async () => {
      const setup = await harness();
      const first = await setup.prepared();
      const second = await prepare(setup.options, setup.dependencies);
      expect(setup.dispatched).toHaveLength(1);
      expect(second).toMatchObject({ digest: first.digest, file: first.file, dispatched: false });
    },
  );

  scenarios.scenario(
    'adopts one complete automatic pull-request receipt for a scoped pull-request delivery',
    async () => {
      const workspace = 'applications/interborough';
      const testPath = 'scripts/design-review-rows.test.ts';
      const observed = workspace + '/' + testPath;
      const changed = answers({
        ...changedAnswer(BASE, HEAD, [observed]),
        [`diff --name-only --diff-filter=d ${BASE}...${HEAD}`]: reply(observed + '\n'),
      });
      const automatic: CiEvidenceRun = {
        id: 77,
        attempt: 1,
        repository: REPOSITORY,
        head: HEAD,
        base: BASE,
        integrationTree: TREE,
        event: 'pull_request',
        workflow: 'Pull request',
        workflowPath: '.github/workflows/pull-request.yml',
        workflowRevision: HEAD,
        verificationPlanDigest: 'd'.repeat(64),
        requestKey: 'e'.repeat(64),
        receiptRequestKey: '',
        checkedRevision: 'f'.repeat(40),
        checkedTree: TREE,
        receiptJobs: {
          static: 'success',
          workspaces: 'success',
          tests: 'success',
        },
        receiptTestFiles: [observed],
        jobs: ['Evidence aggregate'],
      };
      const setup = await harness(
        {
          provider: {
            findRuns: async () => {
              throw new Error('automatic evidence must not dispatch or poll a manual run');
            },
            findAutomaticPullRequestRuns: async () => [automatic],
          },
          readJobs: () => [{ name: 'Evidence aggregate', runner: RUNNER_NAME, startedAt: 't' }],
          plan: (changed) => ({
            ...computeEvidencePlan(changed, {
              knownSlugs: new Set(),
              paths: new Set(changed),
              read: () => undefined,
              selectUnitTests: () => [],
            }),
            unit_tests: [
              {
                workspace,
                paths: [testPath],
                full: false,
              },
            ],
          }),
        },
        {
          route: 'pull-request',
          sourceCriteria: {
            version: 1,
            members: [
              {
                identifier: 'COR-1',
                criteria: [
                  {
                    criterionId: 'AC1',
                    testFiles: [observed],
                  },
                  {
                    criterionId: 'AC2',
                    testFiles: [observed],
                  },
                ],
              },
              {
                identifier: 'COR-2',
                criteria: [
                  {
                    criterionId: 'AC1',
                    testFiles: [observed],
                  },
                ],
              },
            ],
          },
        },
        changed,
      );
      for (const lane of [
        { workspace, full: false, paths: [testPath, 'scripts/another.test.ts'] },
        { workspace, full: true, paths: [] },
      ]) {
        const control = lane.full ? 'whole-suite' : 'missing-file';
        const fallback = await harness(
          {
            mainCheckout: join(sandbox, control),
            plan: (changed, cwd) => ({
              ...setup.dependencies.plan(changed, cwd),
              unit_tests: [lane],
            }),
          },
          { route: 'pull-request', sourceCriteria: setup.options.sourceCriteria },
          answers(),
          control,
        );
        fallback.dependencies.provider.findAutomaticPullRequestRuns = async () => [automatic];
        const prepared = await fallback.prepared();
        expect(prepared.dispatched).toBe(true);
        expect(fallback.dispatched).toHaveLength(1);
      }
      const binding = setup.options.sourceCriteria!;
      const invalid = { ...binding, members: [] };
      const invalidError = await rejectionOf(
        prepare({ ...setup.options, sourceCriteria: invalid }, setup.dependencies),
      );
      expect(String(invalidError)).toContain('--source-criteria must bind every accepted member');
      const active = { state: 'pending' as const, id: automatic.id, attempt: automatic.attempt };
      setup.dependencies.provider.findAutomaticPullRequestRuns = async () => [active];
      const activeError = await rejectionOf(
        prepare({ ...setup.options, waitMinutes: 0 }, setup.dependencies),
      );
      expect(String(activeError)).toContain('automatic pull-request run 77 is still active');
      expect(setup.dispatched).toEqual([]);

      let automaticReads = 0;
      setup.dependencies.provider.findAutomaticPullRequestRuns = async () =>
        automaticReads++ === 0 ? [active] : [automatic];
      const result = await setup.prepared();
      expect(setup.waits).toEqual([10_000]);
      const request = readDeliveryRequest(result.file, result.digest);
      expect(result.dispatched).toBe(false);
      expect(setup.dispatched).toEqual([]);
      expect(request.ciEvidence?.[0]).toMatchObject({
        event: 'pull_request',
        workflowPath: '.github/workflows/pull-request.yml',
        workflowRevision: HEAD,
      });
      const loaded = loadDeliveryVerification(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        { state: setup.state },
      );
      const provider = (attempt: number, checkedTree = TREE) => ({
        findRuns: async (identity: CiEvidenceRequest) => [
          { ...automatic, requestKey: identity.requestKey, attempt, checkedTree },
        ],
      });
      const land = (attempt: number, checkedTree = TREE) =>
        validateLandingEvidence(
          loaded,
          { route: 'pull-request', defaultBranch: 'main' },
          {
            runner: runnerOf(
              answers({
                ...runsAnswer(REPOSITORY, HEAD, [
                  { id: automatic.id, head_sha: HEAD, path: automatic.workflowPath },
                ]),
                ...jobsAnswer(REPOSITORY, automatic.id),
              }),
            ).runner,
            ciProvider: provider(attempt, checkedTree),
          },
        );
      const pullRequestPlan = () => setup.dependencies.plan([observed], setup.options.worktree);
      const verify = (attempt: number) =>
        validateDeliveryCiEvidence(loaded, { ciProvider: provider(attempt), pullRequestPlan });
      expect(await verify(1)).toBeUndefined();
      expect(await verify(2)).toContain('CI evidence for run 77');
      expect(
        await validateDeliveryCiEvidence(loaded, {
          ciProvider: provider(1),
          pullRequestPlan: () => ({ ...pullRequestPlan(), e2e_specs: ['tests/e2e/a.spec.ts'] }),
        }),
      ).toContain('cannot cover the full or browser lanes');

      expect(await land(1)).toBeUndefined();
      expect(await land(2)).toContain('does not match the pinned pull-request attempt');
      expect(await land(1, '2'.repeat(40))).toContain(`expected ${TREE}`);
      for (const member of request.members)
        expect(member.providerRuns).toEqual(
          member.plan.obligations.map((obligation) =>
            expect.objectContaining({
              id: 77,
              attempt: 1,
              obligation: `${obligation.criterionId}:${obligation.commandOrProviderJob}`,
              job: 'Evidence aggregate',
              workflowPath: '.github/workflows/pull-request.yml',
              event: 'pull_request',
            }),
          ),
        );
    },
  );

  scenarios.scenario(
    'freezes issue-only member authorities and refuses a changed accepted batch without redispatching',
    async () => {
      let criteria = ['AC1'];
      const setup = await harness(
        {
          readAssignments: async () => ({
            assignments: [assignmentFor('COR-1', criteria), assignmentFor('COR-2', ['AC1'])],
            refusals: [],
          }),
        },
        { project: undefined },
      );
      for (const identifier of setup.options.issues) {
        const held = await acquireDispatch(setup.state, {
          resource: `issue:${identifier}`,
          runId: 'run',
          ownerId: 'linear:run',
        });
        expect(held.granted).toBe(true);
      }
      const first = await setup.prepared();
      const request = readDeliveryRequest(first.file, first.digest);
      expect(request.members.map((member) => member.authority?.resource)).toEqual([
        'issue:COR-1',
        'issue:COR-2',
      ]);
      criteria = ['AC1', 'AC2'];
      expect(String(await rejectionOf(setup.prepared()))).toContain('accepted batch changed');
      expect(setup.dispatched).toHaveLength(1);
    },
  );

  scenarios.scenario('serializes concurrent issue-only callers to one dispatch', async () => {
    const setup = await harness({}, { project: undefined });
    for (const identifier of setup.options.issues) {
      const held = await acquireDispatch(setup.state, {
        resource: `issue:${identifier}`,
        runId: 'run',
        ownerId: 'linear:run',
      });
      expect(held.granted).toBe(true);
    }
    const results = await Promise.all([setup.prepared(), setup.prepared()]);
    expect(results.filter((result) => result.dispatched)).toHaveLength(1);
    expect(setup.dispatched).toHaveLength(1);
  });

  scenarios.scenario(
    'does not dispatch when an issue-only claim is revoked after the assignment snapshot',
    async () => {
      const setup = await harness({}, { project: undefined });
      const authorities = await Promise.all(
        setup.options.issues.map(async (identifier) => {
          const held = await acquireDispatch(setup.state, {
            resource: `issue:${identifier}`,
            runId: 'run',
            ownerId: 'linear:run',
          });
          if (!held.granted) throw new Error(held.reason);
          return held.authority;
        }),
      );
      const revoked = authorities[1];
      if (revoked === undefined) throw new Error('fixture did not acquire both issue claims');
      let revoke: Promise<boolean> | undefined;
      setup.dependencies.readAssignments = async () => {
        // Queue the revocation behind the assignment snapshot's operation lock. It wins before
        // the subsequent dispatch fence takes the member claims, so no provider transport may run.
        revoke = cancelDispatch(setup.state, revoked);
        return {
          assignments: [assignmentFor('COR-1', ['AC1', 'AC2']), assignmentFor('COR-2', ['AC1'])],
          refusals: [],
        };
      };
      expect(String(await rejectionOf(setup.prepared()))).toContain('transitions are revoked');
      expect(await revoke).toBe(true);
      expect(setup.dispatched).toEqual([]);
    },
  );

  scenarios.scenario(
    'refuses ambiguous provider reads without enqueueing another run',
    async () => {
      const setup = await harness({
        provider: {
          findRuns: async () => [
            { state: 'pending', id: LANDING_RUN_ID, attempt: 1 },
            { state: 'pending', id: LANDING_RUN_ID + 1, attempt: 1 },
          ],
        },
      });
      expect(String(await rejectionOf(setup.prepared()))).toContain(
        'cannot be told from the first',
      );
      expect(setup.dispatched).toHaveLength(0);
    },
  );

  scenarios.scenario(
    'refuses check and landing verification after any issue-only claim is revoked',
    async () => {
      const setup = await harness({}, { project: undefined });
      for (const identifier of setup.options.issues) {
        const held = await acquireDispatch(setup.state, {
          resource: `issue:${identifier}`,
          runId: 'run',
          ownerId: 'linear:run',
        });
        expect(held.granted).toBe(true);
      }
      const prepared = await setup.prepared();
      const request = readDeliveryRequest(prepared.file, prepared.digest);
      const revoked = request.members[1]?.authority;
      if (revoked === undefined) throw new Error('fixture did not retain issue authority');
      expect(await cancelDispatch(setup.state, revoked)).toBe(true);
      const problems = await check(
        {
          file: prepared.file,
          digest: prepared.digest,
          stateDirectory: setup.state.stateDirectory,
        },
        checkDependencies(setup, setup.dispatched[0] ?? []),
      );
      expect(problems.join('\n')).toContain('transitions are revoked');
    },
  );

  scenarios.scenario(
    'refuses a head that is not the published branch head, or a branch without the base',
    async () => {
      const stale = await harness(
        {},
        {},
        answers({
          [`api repos/${REPOSITORY}/git/ref/heads/${BRANCH}`]: reply(
            JSON.stringify({ object: { sha: 'b'.repeat(40) } }),
          ),
        }),
      );
      expect(String(await rejectionOf(stale.prepared()))).toContain('push the head first');

      const apart = await harness(
        {},
        {},
        answers({ [`rev-parse ${HEAD}^{tree}`]: reply(`${'2'.repeat(40)}\n`) }),
      );
      expect(String(await rejectionOf(apart.prepared()))).toContain('does not contain --base');

      const detached = await harness(
        {},
        {},
        answers({ [`merge-base --is-ancestor ${BASE} ${HEAD}`]: reply('', 1) }),
      );
      expect(String(await rejectionOf(detached.prepared()))).toContain('is not an ancestor');
      for (const refused of [stale, apart, detached]) expect(refused.dispatched).toEqual([]);
    },
  );

  scenarios.scenario(
    'refuses a blocked assignment, or a project the run does not lease, before dispatching',
    async () => {
      const blocked = await harness({
        readAssignments: async () => ({
          assignments: [assignmentFor('COR-1', ['AC1']), assignmentFor('COR-2', ['AC1'])],
          refusals: ['- COR-1: blocked by COR-0'],
        }),
      });
      expect(String(await rejectionOf(blocked.prepared()))).toContain('blocked by COR-0');

      const open = assignmentFor('COR-1', ['AC1']);
      open.dependencies = [{ identifier: 'COR-0', status: 'open' }];
      const dependent = await harness({
        readAssignments: async () => ({
          assignments: [open, assignmentFor('COR-2', ['AC1'])],
          refusals: [],
        }),
      });
      expect(String(await rejectionOf(dependent.prepared()))).toContain('COR-0');

      const unleased = await harness({
        leaseResource: async () => {
          throw new UsageError('run run does not hold a live lease on Widgets');
        },
      });
      expect(String(await rejectionOf(unleased.prepared()))).toContain('live lease');
      for (const refused of [blocked, dependent, unleased]) expect(refused.dispatched).toEqual([]);
    },
  );

  scenarios.scenario(
    'refuses an incomplete source acceptance request before any provider read',
    async () => {
      let providerReads = 0;
      let savedRun = true;
      const incomplete = assignmentFor('COR-1', ['AC1', 'AC2']);
      const setup = await harness({
        readAssignments: async () => ({
          assignments: [incomplete, assignmentFor('COR-2', ['AC1'])],
          refusals: [],
        }),
        provider: {
          findRuns: async () => {
            providerReads += 1;
            return savedRun ? [{ state: 'pending', id: LANDING_RUN_ID, attempt: 1 }] : [];
          },
        },
      });
      const initial = await setup.prepared();
      expect(initial.dispatched).toBe(false);
      const pendingFile = join(
        sandbox,
        'tmp/chef/requests',
        `delivery-${BRANCH}-${HEAD.slice(0, 12)}.pending.json`,
      );
      const pending = JSON.parse(readFileSync(pendingFile, 'utf8')) as {
        members: DeliveryMember[];
      };
      pending.members[0]!.plan.obligations = pending.members[0]!.plan.obligations.filter(
        (obligation) => obligation.criterionId !== 'AC1',
      );
      writeFileSync(pendingFile, JSON.stringify(pending));
      providerReads = 0;
      savedRun = false;
      expect(String(await rejectionOf(setup.prepared()))).toContain(
        'unverified acceptance criteria',
      );
      expect(providerReads).toBe(0);
      expect(setup.dispatched).toEqual([]);
    },
  );

  scenarios.scenario(
    'a retry before GitHub lists the dispatched run polls for it and dispatches nothing',
    async () => {
      // GitHub has not listed the run yet: every read finds none.
      const sent: string[][] = [];
      const setup = await harness(
        {
          provider: { findRuns: async () => [] },
          dispatch: (ref, binding, cwd) => {
            const command = dispatchVerificationRun(
              () => reply('https://github.com/acme/widgets/actions/runs/4242\n'),
              ref,
              binding,
              { cwd },
            ).command;
            sent.push(command);
            return command;
          },
        },
        { waitMinutes: 0 },
      );
      expect(String(await rejectionOf(setup.prepared()))).toContain('no run carries request key');
      expect(String(await rejectionOf(setup.prepared()))).toContain('no run carries request key');
      expect(sent).toHaveLength(1);
    },
  );

  // COR-2946: the bound dispatch takes the heavy suites only when the diff's plan requires a full run.
  scenarios.scenario(
    'a leaf change dispatches without the heavy suites; shared and one-way-door changes with them',
    async () => {
      const sent: [string, string | undefined][] = [];
      for (const [index, path] of [
        'applications/interborough/src/routes/agents/agent-memory.svelte',
        'components/cinder/src/components/button/button.svelte',
        'packages/weft/src/core/types/index.ts',
      ].entries()) {
        const setup = await harness(
          { mainCheckout: join(sandbox, `selection-${index}`) },
          {},
          answers(changedAnswer(BASE, HEAD, [path])),
          `selection-${index}`,
        );
        await setup.prepared();
        sent.push([path, inputsOf(setup.dispatched[0] ?? [])['heavy_suites']]);
      }
      expect(sent.map(([, heavy]) => heavy)).toEqual([undefined, 'true', 'true']);
    },
  );

  // A rate limit ends the poll that met it: no further read, dispatch or approval (COR-3004).
  scenarios.scenario('a rate limit while looking for the run stops the polling', async () => {
    const limit = new GitHubRateLimitError(403, new Date(NOW));
    let reads = 0;
    const setup = await harness({
      provider: {
        findRuns: async () => {
          reads += 1;
          if (reads === 1) return [];
          throw limit;
        },
      },
    });
    expect(await rejectionOf(setup.prepared())).toBe(limit);
    expect(reads).toBe(2);
    expect(setup.waits).toEqual([]);
    expect(setup.dispatched).toHaveLength(1);
    expect(
      Object.values(readExecutionSnapshot(setup.state).operations).flatMap(
        (operation) => operation.approval ?? [],
      ),
    ).toEqual([]);
  });

  scenarios.scenario('a rate limit on the pull request lookup dispatches nothing', async () => {
    const limit = new GitHubRateLimitError(429, undefined);
    const setup = await harness(
      {
        provider: {
          findRuns: async () => [],
          findAutomaticPullRequestRuns: async () => {
            throw limit;
          },
        },
      },
      {
        route: 'pull-request',
        sourceCriteria: {
          version: 1,
          members: [
            {
              identifier: 'COR-1',
              criteria: ['AC1', 'AC2'].map((criterionId) => ({
                criterionId,
                testFiles: ['scripts/one.test.ts'],
              })),
            },
            {
              identifier: 'COR-2',
              criteria: [{ criterionId: 'AC1', testFiles: ['scripts/one.test.ts'] }],
            },
          ],
        },
      },
    );
    expect(await rejectionOf(setup.prepared())).toBe(limit);
    expect(setup.dispatched).toEqual([]);
  });

  scenarios.scenario('failed preflight refuses dispatch without consuming the retry', async () => {
    let failed = true;
    const setup = await harness({
      preflight: () => {
        if (failed) throw new Error('lint failed');
      },
    });
    expect(String(await rejectionOf(setup.prepared()))).toContain('lint failed');
    expect(setup.dispatched).toHaveLength(0);
    failed = false;
    await setup.prepared();
    expect(setup.dispatched).toHaveLength(1);
  });

  // The candidate check is the dispatch of the verification run: prepare spends it only after the
  // preflight's reads of the remote answered. A stalled read ends the preflight at its deadline, so
  // nothing is dispatched; the retry after the stall dispatches once (COR-2929).
  scenarios.scenario(
    'a preflight whose remote read timed out dispatches no candidate check, and the retry dispatches one',
    async () => {
      const stalled: Runner = (_command, options) => {
        expect(options?.timeoutMilliseconds).toBe(PREFLIGHT_DEADLINE_MILLISECONDS);
        return { code: 143, stdout: '', stderr: 'timed out\n', timedOut: true };
      };
      let recovered = false;
      const setup = await harness({
        preflight: (candidate) => {
          if (recovered) return;
          candidatePreflight({ ...candidate, runner: stalled, platform: 'linux' });
        },
      });
      const message = String(await rejectionOf(setup.prepared()));
      expect(message).toContain(`timed out after ${PREFLIGHT_DEADLINE_MILLISECONDS} ms`);
      expect(message).toContain(HEAD);
      expect(setup.dispatched).toHaveLength(0);
      recovered = true;
      await setup.prepared();
      expect(setup.dispatched).toHaveLength(1);
    },
  );

  scenarios.scenario('a worktree changed during preflight cannot dispatch', async () => {
    const table = answers();
    const setup = await harness(
      {
        preflight: () => {
          table['-c core.fsmonitor=false status --porcelain'] = reply(' M changed.ts\n');
        },
      },
      {},
      table,
    );
    expect(String(await rejectionOf(setup.prepared()))).toContain(
      'worktree changed during preflight',
    );
    expect(setup.dispatched).toHaveLength(0);
  });

  scenarios.scenario(
    'plans from every changed path, deletions included, and hashes only the kept ones',
    async () => {
      let planned: string[] = [];
      const setup = await harness(
        {
          plan: (changed) => {
            planned = changed;
            return computeEvidencePlan(changed, {
              knownSlugs: new Set(),
              paths: new Set(changed),
              read: () => undefined,
              selectUnitTests: () => [],
            });
          },
        },
        {},
        answers({
          [`diff --name-only -z --no-renames ${BASE}...${HEAD}`]: reply('a.ts\0gone.ts\0'),
          [`diff --name-only --diff-filter=d ${BASE}...${HEAD}`]: reply('a.ts\n'),
        }),
      );
      const result = await setup.prepared();
      expect(planned).toEqual(['a.ts', 'gone.ts']);
      const request = readDeliveryRequest(result.file, result.digest);
      for (const member of request.members)
        for (const obligation of member.plan.obligations)
          expect(obligation.relevantInputs).toEqual(['a.ts']);
    },
  );

  scenarios.scenario(
    'a retry refuses a blocker that appeared since, though it reuses the saved members',
    async () => {
      const setup = await harness({ readJobs: () => [] }, { waitMinutes: 0 });
      expect(String(await rejectionOf(setup.prepared()))).toContain('has no runner yet');
      const blocked = await rejectionOf(
        prepare(setup.options, {
          ...setup.dependencies,
          readAssignments: async () => ({
            assignments: [assignmentFor('COR-1', ['AC1', 'AC2']), assignmentFor('COR-2', ['AC1'])],
            refusals: ['- COR-1: blocked by COR-0'],
          }),
        }),
      );
      expect(String(blocked)).toContain('blocked by COR-0');
      expect(setup.dispatched).toHaveLength(1);
    },
  );

  scenarios.scenario(
    'saved members are reused within the lease lifetime and read again after it',
    async () => {
      // GitHub as it is: a run carries the request key it was dispatched with.
      const keys: string[] = [];
      const sent: string[][] = [];
      const setup = await harness(
        {
          readJobs: () => [],
          provider: {
            findRuns: async (identity: CiEvidenceRequest) =>
              keys.includes(identity.requestKey)
                ? [{ state: 'pending' as const, id: LANDING_RUN_ID, attempt: 1 }]
                : [],
          },
          dispatch: (ref, binding, cwd) => {
            const command = dispatchVerificationRun(
              () => reply('https://github.com/acme/widgets/actions/runs/4242\n'),
              ref,
              binding,
              { cwd },
            ).command;
            keys.push(binding.request);
            sent.push(command);
            return command;
          },
        },
        { waitMinutes: 0 },
      );
      await rejectionOf(setup.prepared());
      // The issue is edited in Linear afterwards: a new revision would mean a new request key.
      const edited = async () => {
        const first = assignmentFor('COR-1', ['AC1', 'AC2']);
        first.identity = { ...first.identity, revision: 'edited' };
        return { assignments: [first, assignmentFor('COR-2', ['AC1'])], refusals: [] };
      };
      const retry = (now: number) =>
        rejectionOf(
          prepare(setup.options, {
            ...setup.dependencies,
            readAssignments: edited,
            now: () => now,
          }),
        );
      await retry(NOW + 60_000);
      expect(sent).toHaveLength(1);
      await retry(NOW + 13 * 60 * 60 * 1000);
      expect(sent).toHaveLength(2);
      expect(keys[1]).not.toBe(keys[0]);
    },
  );

  scenarios.scenario('two overlapping prepares for one head dispatch once', async () => {
    const setup = await harness({}, { waitMinutes: 0 });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    // The first read waits until both calls are under way, so neither has seen the other's run.
    const provider = {
      findRuns: async () => {
        reads += 1;
        if (reads === 1) await held;
        return setup.dispatched.length > 0
          ? [{ state: 'pending' as const, id: LANDING_RUN_ID, attempt: 1 }]
          : [];
      },
    };
    const first = prepare(setup.options, { ...setup.dependencies, provider });
    const second = prepare(setup.options, { ...setup.dependencies, provider });
    release();
    await Promise.allSettled([first, second]);
    expect(setup.dispatched).toHaveLength(1);
  });

  scenarios.scenario(
    'says to run it again, without a second dispatch, when the evidence job has no runner yet',
    async () => {
      const setup = await harness({
        readJobs: () => [{ name: EVIDENCE_JOB, runner: '', startedAt: '' }],
      });
      expect(String(await rejectionOf(setup.prepared()))).toContain('has no runner yet');
      expect(setup.dispatched).toHaveLength(1);
      const again = await prepare(setup.options, {
        ...setup.dependencies,
        provider: { findRuns: async () => [{ state: 'pending', id: LANDING_RUN_ID, attempt: 1 }] },
        readJobs: () => [{ name: EVIDENCE_JOB, runner: RUNNER_NAME, startedAt: 't' }],
      });
      expect(again.dispatched).toBe(false);
      expect(setup.dispatched).toHaveLength(1);
    },
  );

  scenarios.scenario(
    'a retry refuses a changed accepted batch rather than changing the key or run',
    async () => {
      const first = await harness({}, {}, answers(), 'retry');
      // The first attempt dispatches, then gives up: the evidence job never gets a runner.
      const gaveUp = await rejectionOf(
        prepare(first.options, {
          ...first.dependencies,
          readJobs: () => [{ name: EVIDENCE_JOB, runner: '', startedAt: '' }],
        }),
      );
      expect(String(gaveUp)).toContain('has no runner yet');
      expect(first.dispatched).toHaveLength(1);
      // A changed criterion is accepted source material, so a fresh read must not reuse the run.
      let reads = 0;
      const edited = assignmentFor('COR-1', ['AC1', 'AC2', 'AC3']);
      edited.identity.digest = digest(
        JSON.stringify({ ...edited, identity: { ...edited.identity, digest: undefined } }),
      );
      const retried = rejectionOf(
        prepare(first.options, {
          ...first.dependencies,
          readAssignments: async () => {
            reads += 1;
            return { assignments: [edited, assignmentFor('COR-2', ['AC1'])], refusals: [] };
          },
          readJobs: () => [{ name: EVIDENCE_JOB, runner: RUNNER_NAME, startedAt: 't' }],
        }),
      );
      expect(String(await retried)).toContain('accepted batch changed');
      expect(reads).toBe(1);
      expect(first.dispatched).toHaveLength(1);
    },
  );

  scenarios.scenario(
    'reuses one bound run when only a Linear progress comment changes the revision',
    async () => {
      const first = await harness(
        { readJobs: () => [{ name: EVIDENCE_JOB, runner: '', startedAt: '' }] },
        {},
        answers(),
        'progress-comment',
      );
      expect(String(await rejectionOf(first.prepared()))).toContain('has no runner yet');
      const progressOnly = assignmentFor('COR-1', ['AC1', 'AC2']);
      progressOnly.identity.revision = 'progress-comment';
      progressOnly.identity.digest = digest(
        JSON.stringify({
          ...progressOnly,
          identity: { ...progressOnly.identity, digest: undefined },
        }),
      );
      const retried = await prepare(first.options, {
        ...first.dependencies,
        readAssignments: async () => ({
          assignments: [progressOnly, assignmentFor('COR-2', ['AC1'])],
          refusals: [],
        }),
        provider: { findRuns: async () => [{ state: 'pending', id: LANDING_RUN_ID, attempt: 1 }] },
        readJobs: () => [{ name: EVIDENCE_JOB, runner: RUNNER_NAME, startedAt: 't' }],
      });
      expect(retried.dispatched).toBe(false);
      expect(first.dispatched).toHaveLength(1);
      const request = readDeliveryRequest(retried.file, retried.digest);
      expect(request.members[0]?.assignment.identity.revision).toBe('fixture');
    },
  );

  scenarios.scenario(
    'says which authority is missing when the run holds no local one',
    async () => {
      const setup = await harness({ leaseResource: async () => 'project:other' });
      expect(String(await rejectionOf(setup.prepared()))).toContain(
        'no current local authority for project:other',
      );
      expect(setup.dispatched).toEqual([]);
    },
  );

  scenarios.scenario(
    'refuses a bound run that already failed: the same head cannot be dispatched twice',
    async () => {
      const setup = await harness({
        provider: { findRuns: async () => [{ state: 'failed', id: LANDING_RUN_ID, attempt: 1 }] },
      });
      expect(String(await rejectionOf(setup.prepared()))).toContain('push a new head');
      expect(setup.dispatched).toEqual([]);
    },
  );
});

scenarios.describe('check', () => {
  scenarios.scenario(
    'a fetch that timed out refuses with the deadline and the head, and nothing runs after it (COR-2929)',
    async () => {
      const setup = await harness();
      const result = await setup.prepared();
      const table = answers({
        'fetch origin main': { code: 143, stdout: '', stderr: 'timed out\n', timedOut: true },
      });
      const { runner, calls } = runnerOf(table);
      const seen: (number | undefined)[] = [];
      let verdictReads = 0;
      const problems = await check(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        {
          ...checkDependencies(setup, setup.dispatched[0] ?? [], table),
          runner: (command, options) => {
            if (command[1] === 'fetch') seen.push(options?.timeoutMilliseconds);
            return runner(command, options);
          },
          readVerdicts: () => {
            verdictReads += 1;
            return undefined;
          },
        },
      );
      expect(seen).toEqual([REMOTE_GIT_DEADLINE_MILLISECONDS]);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(`timed out after ${REMOTE_GIT_DEADLINE_MILLISECONDS} ms`);
      expect(problems[0]).toContain('git fetch origin main');
      // Only the fetch ran: no head read, merge-tree, or landing check followed it.
      expect(calls).toEqual(['fetch origin main']);
      expect(verdictReads).toBe(0);
      // The candidate check (the dispatch the request recorded) was spent once, before the stall,
      // and neither the stalled nor a recovered check reads it again.
      expect(setup.dispatched).toHaveLength(1);
      await check(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        checkDependencies(setup, setup.dispatched[0] ?? []),
      );
      expect(setup.dispatched).toHaveLength(1);
    },
  );

  scenarios.scenario(
    'refuses a run no dispatch bound, naming each validator that refuses',
    async () => {
      const setup = await harness();
      const result = await setup.prepared();
      const unbound = await check(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        checkDependencies(setup, [], answers(), { findRuns: async () => [] }),
      );
      expect(unbound).toContain(
        'CI evidence for run 4242 is missing its successful aggregate or required job',
      );
      expect(
        unbound.some((problem) => problem.includes('not one finished authenticated run')),
      ).toBe(true);

      // A run that carries another plan digest than the one the request pinned.
      const command = [...(setup.dispatched[0] ?? [])];
      const staleIndex = command.findIndex((word) => word.startsWith('verification_plan='));
      command[staleIndex] = `verification_plan=${'f'.repeat(64)}`;
      const stale = await check(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        checkDependencies(setup, command),
      );
      expect(stale.some((problem) => problem.includes('carries evidence digest'))).toBe(true);
    },
  );

  scenarios.scenario(
    'refuses a red run, whether the provider reports it failed or the head lists it red',
    async () => {
      const setup = await harness();
      const result = await setup.prepared();
      const failed = await check(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        checkDependencies(setup, [], answers(), {
          findRuns: async () => [{ state: 'failed', id: LANDING_RUN_ID, attempt: 1 }],
        }),
      );
      expect(failed.length).toBeGreaterThan(0);
      expect(failed.some((problem) => problem.includes('not one finished authenticated run'))).toBe(
        true,
      );

      const red = await check(
        { file: result.file, digest: result.digest, stateDirectory: setup.state.stateDirectory },
        checkDependencies(
          setup,
          setup.dispatched[0] ?? [],
          answers({
            ...runsAnswer(REPOSITORY, HEAD, [{ head_sha: HEAD, conclusion: 'failure' }]),
            ...jobsAnswer(REPOSITORY, LANDING_RUN_ID, 'failure'),
          }),
        ),
      );
      expect(red.some((problem) => problem.includes('is red'))).toBe(true);
    },
  );

  scenarios.scenario(
    'refuses a head that is not the request head, a moved base, and a wrong digest',
    async () => {
      const setup = await harness();
      const result = await setup.prepared();
      const base = { file: result.file, stateDirectory: setup.state.stateDirectory };
      const moved = await check(
        { ...base, digest: result.digest },
        checkDependencies(
          setup,
          setup.dispatched[0] ?? [],
          answers({
            'rev-parse refs/remotes/origin/main^{commit}': reply(`${'d'.repeat(40)}\n`),
            [`merge-tree --write-tree ${'d'.repeat(40)} ${HEAD}`]: reply(`${TREE}\n`),
          }),
        ),
      );
      // The request's base is not an ancestor of this main, so the moved base is refused.
      expect(moved.join('\n')).toContain('verification request has a stale base');
      expect(moved.join('\n')).toContain('is not an ancestor of main');

      const elsewhere = await check(
        { ...base, digest: result.digest, head: 'b'.repeat(40) },
        checkDependencies(
          setup,
          setup.dispatched[0] ?? [],
          answers({ [`merge-tree --write-tree ${BASE} ${'b'.repeat(40)}`]: reply(`${TREE}\n`) }),
        ),
      );
      expect(elsewhere).toContain('verification request has a stale reviewed head');

      const wrong = await check(
        { ...base, digest: '0'.repeat(64) },
        checkDependencies(setup, setup.dispatched[0] ?? []),
      );
      expect(wrong[0]).toContain('does not load');
    },
  );

  // Owner decision, 2026-11-21: a moved base never needs a new evidence run. When the head merges
  // into the new base without a conflict, `check` proceeds, as `deliver.ts` does; a conflict is the
  // refusal, with its paths.
  scenarios.scenario(
    'accepts a moved base the head merges into cleanly, and names a conflict',
    async () => {
      const setup = await harness();
      const result = await setup.prepared();
      const base = { file: result.file, stateDirectory: setup.state.stateDirectory };
      const newBase = 'd'.repeat(40);
      const movedMain = {
        'rev-parse refs/remotes/origin/main^{commit}': reply(`${newBase}\n`),
        [`merge-tree --write-tree ${newBase} ${HEAD}`]: reply(`${TREE}\n`),
        [`merge-base --is-ancestor ${BASE} ${newBase}`]: reply(),
        [`${MERGE_TREE} ${BASE} ${HEAD}`]: reply(`${TREE}\0`),
      };
      const accepted = await check(
        { ...base, digest: result.digest },
        checkDependencies(
          setup,
          setup.dispatched[0] ?? [],
          answers({
            ...movedMain,
            [`${MERGE_TREE} ${newBase} ${HEAD}`]: reply(`${TREE}\0`),
            [`rev-list --reverse ${BASE}..${newBase}`]: reply(`${newBase}\n`),
          }),
        ),
      );
      expect(accepted).toEqual([]);

      const conflicted = await check(
        { ...base, digest: result.digest },
        checkDependencies(
          setup,
          setup.dispatched[0] ?? [],
          answers({
            ...movedMain,
            [`${MERGE_TREE} ${newBase} ${HEAD}`]: reply(`${TREE}\0a.ts\0`, 1),
          }),
        ),
      );
      expect(conflicted.join('\n')).toContain('conflicts with main at a.ts');
    },
  );
});

scenarios.describe('the real branch merge', () => {
  /** `directMerge` of a freshly prepared request, with the run the provider reports for `bound`. */
  async function landPrepared(bound: boolean) {
    const setup = await harness({}, {}, answers(), bound ? 'state-bound' : 'state-unbound');
    const result = await setup.prepared();
    const configPath = join(sandbox, 'repository.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        repository: REPOSITORY,
        defaultBranch: 'main',
        worktreeRoots: { claude: '/c', codex: '/x' },
        manifestName: 'widgets',
        installCommand: 'install-command',
        gateCommand: 'true',
        affectedCheckCommand: 'true',
        mergeMethod: 'squash',
      }),
    );
    const provider: Pick<CiEvidenceProvider, 'findRuns'> = bound
      ? providerFor(setup.dispatched[0] ?? [])
      : { findRuns: async () => [] };
    {
      // `main` has not moved since the request's base, so the moved-base check is not asked.
      const world = branchRunner(sandbox);
      writeFileSync(world.messageFile, 'COR-1: Add widgets\n');
      return directMerge(
        {
          configPath,
          branch: BRANCH,
          head: HEAD,
          messageFile: world.messageFile,
          intended: [],
          worktree: setup.options.worktree,
          verification: {
            file: result.file,
            digest: result.digest,
            stateDirectory: setup.state.stateDirectory,
          },
        },
        {
          runner: world.runner,
          guards: () => ({ ok: true, failures: [] }),
          verification: { state: setup.state, transport: transportFor(), ciProvider: provider },
        },
      );
    }
  }

  scenarios.scenario('accepts a prepared request at the verification steps', async () => {
    const landed = await landPrepared(true);
    expect(landed).toMatchObject({ failedStep: null, merged: true });
  });

  scenarios.scenario(
    'refuses the same request when no run carries its dispatched inputs',
    async () => {
      const refused = await landPrepared(false);
      expect(refused.failedStep).toBe('verification');
    },
  );
});

scenarios.describe('the command line and the workflow it binds', () => {
  scenarios.scenario(
    'main.yml names the evidence job and takes the three inputs and the run name the binding uses',
    () => {
      const workflow = readFileSync(
        join(import.meta.dirname, '..', '..', '.github/workflows/main.yml'),
        'utf8',
      );
      expect(workflow).toContain(`    name: ${EVIDENCE_JOB}\n`);
      for (const input of ['verification_request', 'verification_plan', 'verification_base'])
        expect(workflow).toContain(`      ${input}:\n`);
      expect(workflow).toContain("format('P07 {0}', inputs.verification_request)");
    },
  );

  scenarios.scenario(
    'a refusal exits 1 with its reason, and a bad flag is a usage error',
    async () => {
      const setup = await harness({
        leaseResource: async () => {
          throw new UsageError('run run does not hold a live lease on Widgets');
        },
      });
      const flags = [
        'prepare',
        '--branch',
        BRANCH,
        '--head',
        HEAD,
        '--worktree',
        setup.options.worktree,
        '--base',
        BASE,
        '--run',
        'run',
        '--project',
        'Widgets',
        '--issue',
        'COR-1',
        '--issue',
        'COR-2',
      ];
      const refused = await run(flags, { prepare: setup.dependencies });
      expect(refused.code).toBe(1);
      expect(refused.output).toContain('REFUSED: run run does not hold a live lease');
      const asJson = await run([...flags, '--json'], { prepare: setup.dependencies });
      expect(JSON.parse(asJson.output)).toMatchObject({ ok: false });
      expect(String(await rejectionOf(run([...flags, '--route', 'tag'])))).toContain('--route');
    },
  );

  scenarios.scenario('prints usage, and refuses a missing subcommand or member', async () => {
    const help = await run(['--help']);
    expect(help.output).toContain('delivery-request.ts prepare');
    expect(String(await rejectionOf(run([])))).toContain('subcommand');
    expect(
      String(
        await rejectionOf(
          run([
            'prepare',
            '--branch',
            BRANCH,
            '--head',
            HEAD,
            '--worktree',
            sandbox,
            '--base',
            BASE,
            '--run',
            'run',
            '--project',
            'Widgets',
          ]),
        ),
      ),
    ).toContain('--issue is required');
  });

  scenarios.scenario(
    'reapproves an explicit authenticated rerun through the command path',
    async () => {
      const setup = await harness();
      const prepared = await setup.prepared();
      const rerunTransport = {
        ...transportFor(),
        run: () => ({
          repository: REPOSITORY,
          revision: HEAD,
          status: 'completed',
          conclusion: 'success',
          workflow: 'Main',
          workflowPath: '.github/workflows/main.yml',
          event: 'workflow_dispatch',
          attempt: 2,
        }),
        job: () => ({
          id: 9,
          name: EVIDENCE_JOB,
          status: 'completed',
          conclusion: 'success',
          runtime: 'GitHub Actions rerun',
          inventory: [],
          assertionPassed: null,
        }),
      };
      const args = [
        'reapprove-rerun',
        '--file',
        prepared.file,
        '--digest',
        prepared.digest,
        '--attempt',
        '2',
        '--state-directory',
        setup.state.stateDirectory,
        '--json',
      ];
      const requestDirectory = join(sandbox, 'tmp/chef/requests');
      const beforeProof = readdirSync(requestDirectory).toSorted();
      const stateBeforeProof = readFileSync(setup.state.statePath, 'utf8');
      const proof = await run([...args, '--proof'], {
        reapprove: { state: setup.state, transport: rerunTransport },
      });
      expect(JSON.parse(proof.output)).toMatchObject({ proof: true, attempt: 2 });
      expect(readdirSync(requestDirectory).toSorted()).toEqual(beforeProof);
      expect(readFileSync(setup.state.statePath, 'utf8')).toBe(stateBeforeProof);
      const refusedArgs = [...args];
      refusedArgs[refusedArgs.indexOf('--attempt') + 1] = '3';
      const refused = await rejectionOf(
        run([...refusedArgs, '--proof'], {
          reapprove: { state: setup.state, transport: rerunTransport },
        }),
      );
      expect(String(refused)).toContain('not on requested attempt 3');
      expect(readdirSync(requestDirectory).toSorted()).toEqual(beforeProof);
      expect(readFileSync(setup.state.statePath, 'utf8')).toBe(stateBeforeProof);
      const acceptedResults = await Promise.all(
        Array.from({ length: 2 }, () =>
          run(args, { reapprove: { state: setup.state, transport: rerunTransport } }),
        ),
      );
      const accepted = acceptedResults[0];
      const repeated = acceptedResults[1];
      if (accepted === undefined || repeated === undefined)
        throw new Error('concurrent reapproval did not return both results');
      const replacement = JSON.parse(accepted.output) as { file: string; digest: string };
      expect(repeated.output).toBe(accepted.output);
      expect(readDeliveryRequest(replacement.file, replacement.digest).environment).toBe(
        'GitHub Actions rerun',
      );
      expect(existsSync(replacement.file)).toBe(true);
      expect(
        readExecutionSnapshot(setup.state).operations[`delivery:${BRANCH}:${HEAD.slice(0, 12)}`]
          ?.approvalHistory,
      ).toHaveLength(1);
      const rejectedSetup = await harness(
        {
          provider: {
            async findRuns(identity) {
              return [
                landingRun(
                  identity,
                  { base: BASE, revision: HEAD, integrationTree: TREE },
                  {
                    requestKey: identity.requestKey,
                    receiptRequestKey: identity.requestKey,
                    verificationPlanDigest: identity.verificationPlanDigest,
                    base: BASE,
                    jobs: [EVIDENCE_JOB, 'Evidence aggregate'],
                  },
                ),
              ];
            },
          },
        },
        {},
        answers(),
        'rejected-rerun-state',
      );
      const rejectedPrepared = await rejectedSetup.prepared();
      const rejectedRequest = readDeliveryRequest(rejectedPrepared.file, rejectedPrepared.digest);
      await cancelDispatch(rejectedSetup.state, rejectedRequest.authority);
      const beforeRejectedApproval = readdirSync(requestDirectory).toSorted();
      expect(
        String(
          await rejectionOf(
            run(
              [
                'reapprove-rerun',
                '--file',
                rejectedPrepared.file,
                '--digest',
                rejectedPrepared.digest,
                '--attempt',
                '2',
                '--state-directory',
                rejectedSetup.state.stateDirectory,
              ],
              { reapprove: { state: rejectedSetup.state, transport: rerunTransport } },
            ),
          ),
        ),
      ).toContain('is cancelled');
      expect(readdirSync(requestDirectory).toSorted()).toEqual(beforeRejectedApproval);
    },
  );
});

await scenarios.settled();
