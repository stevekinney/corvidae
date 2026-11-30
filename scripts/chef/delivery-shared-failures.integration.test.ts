import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { rejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import type { RunFailures } from './ci-compare.ts';
import type { CiEvidenceObservation } from './ci-evidence.ts';
import { branchRunner } from './deliver.test-support.ts';
import { readDeliveryRequest } from './delivery-completion.ts';
import {
  check,
  EVIDENCE_JOB,
  prepare,
  type CheckDependencies,
  type PrepareDependencies,
  type PrepareOptions,
} from './delivery-request.ts';
import {
  loadDeliveryVerification,
  type DeliveryVerificationDependencies,
} from './delivery-verification.ts';
import { directMerge } from './direct-merge.ts';
import {
  acquireDispatch,
  createExecutionStateStore,
  readExecutionSnapshot,
  type ExecutionStateStore,
} from './execution-state.ts';
import { runControl } from './gate-run.ts';
import {
  greenLandingAnswers,
  LANDING_RUN_ID,
  runsAnswer,
} from './landing-evidence.test-support.ts';
import type { Runner, RunnerResult } from './process-runner.ts';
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
const BROWSER = 'Browser suites / chromium (1/2)';
const TEST = 'tests/e2e/a.spec.ts:1:1 › opens the page';
const OTHER_RUN = '9001';

const reply = (stdout = '', code = 0, stderr = ''): RunnerResult => ({ code, stdout, stderr });

let sandbox: string;

const scenarios = createScenarios({
  setUp: () => {
    const scratch = join(process.cwd(), 'tmp/chef/delivery-shared-failure-tests');
    mkdirSync(scratch, { recursive: true });
    sandbox = mkdtempSync(join(scratch, 'case-'));
    mkdirSync(join(sandbox, 'worktree'));
  },
  tearDown: () => {
    rmSync(sandbox, { recursive: true, force: true });
  },
});

function assignmentFor(identifier: string): Assignment {
  const assignment: Assignment = {
    version: assignmentVersion,
    identity: { identifier, revision: 'fixture', repository: REPOSITORY, base: BASE, digest: '' },
    criteria: [{ id: 'AC1', text: `AC1 of ${identifier}` }],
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
    // The run to compare with: on another branch, at another head.
    [`run view ${OTHER_RUN} --repo ${REPOSITORY} --json headBranch,headSha`]: reply(
      JSON.stringify({ headBranch: 'other', headSha: 'b'.repeat(40) }),
    ),
    ...extra,
  };
}

function runnerOf(table: Record<string, RunnerResult>): Runner {
  return (command) => table[command.slice(1).join(' ')] ?? reply('', 1, 'unexpected command');
}

/** A red run: the browser job and the aggregate failed, and every other job succeeded. */
const RED = {
  state: 'failed' as const,
  id: LANDING_RUN_ID,
  attempt: 1,
  failedJobs: [BROWSER, 'Evidence aggregate'],
};

function failures(
  id: number,
  jobs: { name: string; tests: string[] }[],
  conclusion = 'failure',
): RunFailures {
  return {
    id: String(id),
    status: 'completed',
    conclusion,
    jobs: jobs.map((job) => ({ ...job, steps: [], unknown: false })),
  };
}

/** Run `LANDING_RUN_ID` failed the browser job on `TEST`; run `OTHER_RUN` failed it on `otherTests`. */
function readRunFailures(otherTests: string[] = [TEST], otherConclusion = 'failure') {
  return (id: string): RunFailures =>
    id === String(LANDING_RUN_ID)
      ? failures(LANDING_RUN_ID, [{ name: BROWSER, tests: [TEST] }])
      : failures(
          Number(id),
          otherConclusion === 'failure' ? [{ name: BROWSER, tests: otherTests }] : [],
          otherConclusion,
        );
}

/** What `gate-run.ts control --json` writes for a candidate that fails on `TEST` and a base that may. */
function controlFile(baseFails: boolean): string {
  const result = runControl(
    {
      candidate: 'candidate',
      base: 'base',
      command: 'the gate',
      iterations: 1,
      log: join(sandbox, 'control.tsv'),
    },
    {
      load: () => 0,
      runner: (_command, options) => {
        const fails = options?.cwd === 'base' ? baseFails : true;
        return {
          code: fails ? 1 : 0,
          stdout: fails ? `  1) [chromium] › ${TEST}` : '',
          stderr: '',
        };
      },
    },
  );
  const file = join(sandbox, 'control.json');
  writeFileSync(file, JSON.stringify(result));
  return file;
}

interface Setup {
  options: PrepareOptions;
  dependencies: PrepareDependencies;
  state: ExecutionStateStore;
  /** What the provider reports for the bound run. */
  observed: { runs: CiEvidenceObservation[] };
}

async function setup(table: Record<string, RunnerResult> = answers()): Promise<Setup> {
  const state = createExecutionStateStore({
    stateDirectory: join(sandbox, 'state'),
    hostId: 'fixture',
  });
  const acquired = await acquireDispatch(state, {
    resource: 'project:p1',
    runId: 'run',
    ownerId: 'linear:run',
  });
  if (!acquired.granted) throw new Error(acquired.reason);
  const observed: { runs: CiEvidenceObservation[] } = { runs: [] };
  const dependencies: PrepareDependencies = {
    runner: runnerOf(table),
    repository: REPOSITORY,
    defaultBranch: 'main',
    mainCheckout: sandbox,
    state,
    readAssignments: async () => ({ assignments: [assignmentFor('COR-1')], refusals: [] }),
    leaseResource: async () => 'project:p1',
    plan: (changed) =>
      computeEvidencePlan(changed, {
        knownSlugs: new Set(),
        paths: new Set(changed),
        read: () => undefined,
        selectUnitTests: () => [],
      }),
    provider: { findRuns: async () => observed.runs },
    readJobs: () => [{ name: EVIDENCE_JOB, runner: RUNNER_NAME, startedAt: 't' }],
    now: () => NOW,
    wait: async () => {},
    preflight: () => {},
    dispatch: (ref, binding, cwd) => {
      observed.runs = [{ state: 'pending', id: LANDING_RUN_ID, attempt: 1 }];
      return dispatchVerificationRun(
        () => reply('https://github.com/acme/widgets/actions/runs/4242\n'),
        ref,
        binding,
        { cwd },
      ).command;
    },
    readRunFailures: readRunFailures(),
  };
  return {
    options: {
      branch: BRANCH,
      head: HEAD,
      worktree: join(sandbox, 'worktree'),
      base: BASE,
      run: 'run',
      project: 'Widgets',
      issues: ['COR-1'],
      route: 'branch',
      track: true,
      close: true,
      leaveOpen: [],
      waitMinutes: 1,
    },
    dependencies,
    state,
    observed,
  };
}

/** A transport whose run is red and whose evidence job is green, as a browser-only failure leaves them. */
function redTransport(): NonNullable<DeliveryVerificationDependencies['transport']> {
  return {
    run: () => ({
      repository: REPOSITORY,
      revision: HEAD,
      status: 'completed',
      conclusion: 'failure',
      workflow: 'Main',
      workflowPath: '.github/workflows/main.yml',
      event: 'workflow_dispatch',
      attempt: 1,
    }),
    job: (_id, name) => ({
      id: 3,
      name,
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

function redCheckDependencies(state: ExecutionStateStore, observation: CiEvidenceObservation) {
  const dependencies: CheckDependencies = {
    runner: runnerOf(
      answers(runsAnswer(REPOSITORY, HEAD, [{ head_sha: HEAD, conclusion: 'failure' }])),
    ),
    defaultBranch: 'main',
    verification: {
      state,
      transport: redTransport(),
      ciProvider: { findRuns: async () => [observation] },
    },
  };
  return dependencies;
}

/** Prepare while the run is pending (the first approval), then again once it is red, with entries. */
async function prepareThenAcceptRed(sharedFailures: string[], red: CiEvidenceObservation = RED) {
  const world = await setup();
  const first = await prepare(world.options, world.dependencies);
  world.observed.runs = [red];
  const second = await prepare({ ...world.options, sharedFailures }, world.dependencies);
  return { world, first, second };
}

scenarios.describe('delivery of a run red only on shared failures', () => {
  scenarios.scenario(
    'records each entry in the digest-pinned request, replacing the earlier approval (AC1)',
    async () => {
      const { world, first, second } = await prepareThenAcceptRed([`${BROWSER}=${OTHER_RUN}`]);
      expect(second.digest).not.toBe(first.digest);
      expect(second.dispatched).toBe(false);
      const request = readDeliveryRequest(second.file, second.digest);
      expect(request.sharedFailures).toEqual([
        {
          job: BROWSER,
          evidence: { kind: 'run', runId: Number(OTHER_RUN) },
          tests: [TEST],
          runId: LANDING_RUN_ID,
          attempt: 1,
        },
      ]);
      expect(second.digest).toBe(digest(readFileSync(second.file, 'utf8')));
      // The entries are what the digest covers: a file with another list does not load.
      const tampered = readFileSync(second.file, 'utf8').replace(`"${BROWSER}"`, '"Another job"');
      writeFileSync(second.file, tampered);
      expect(() => readDeliveryRequest(second.file, second.digest)).toThrow('digest');
      writeFileSync(second.file, JSON.stringify(request));
      expect(
        readExecutionSnapshot(world.state).operations[second.operationId]?.approval?.requestDigest,
      ).toBe(second.digest);
    },
  );

  scenarios.scenario(
    'passes a bound run whose every failed job is covered, the aggregate included (AC2)',
    async () => {
      const { world, second } = await prepareThenAcceptRed([`${BROWSER}=${OTHER_RUN}`]);
      const problems = await check(
        {
          file: second.file,
          digest: second.digest,
          stateDirectory: world.state.stateDirectory,
        },
        redCheckDependencies(world.state, RED),
      );
      expect(problems).toEqual([]);
    },
  );

  scenarios.scenario('refuses a failed job without an entry, as before (AC2)', async () => {
    const { world, second } = await prepareThenAcceptRed([`${BROWSER}=${OTHER_RUN}`]);
    const problems = await check(
      { file: second.file, digest: second.digest, stateDirectory: world.state.stateDirectory },
      redCheckDependencies(world.state, {
        ...RED,
        failedJobs: [BROWSER, 'Unit tests (lane 3)', 'Evidence aggregate'],
      }),
    );
    expect(problems.join('\n')).toContain('Unit tests (lane 3)');
    // The landing check refuses it too, independently of the verification step.
    const landing = problems.filter((problem) => problem.includes('shared failure'));
    expect(landing.length).toBeGreaterThanOrEqual(2);
  });

  scenarios.scenario(
    'refuses a red run when no entry was recorded, and an aggregate that fails alone (AC2)',
    async () => {
      const world = await setup();
      const first = await prepare(world.options, world.dependencies);
      const problems = await check(
        { file: first.file, digest: first.digest, stateDirectory: world.state.stateDirectory },
        redCheckDependencies(world.state, RED),
      );
      expect(problems.length).toBeGreaterThan(0);
      world.observed.runs = [RED];
      expect(String(await rejectionOf(prepare(world.options, world.dependencies)))).toContain(
        'push a new head',
      );
    },
  );

  scenarios.scenario(
    'refuses an entry whose evidence does not show the same failure (AC3)',
    async () => {
      const world = await setup();
      await prepare(world.options, world.dependencies);
      world.observed.runs = [RED];
      const refuse = async (sharedFailures: string[], dependencies = world.dependencies) =>
        String(await rejectionOf(prepare({ ...world.options, sharedFailures }, dependencies)));

      // The comparison run's job passed, failed on other tests, or the run did not fail at all.
      expect(
        await refuse([`${BROWSER}=${OTHER_RUN}`], {
          ...world.dependencies,
          readRunFailures: readRunFailures(['tests/e2e/b.spec.ts:9:9 › another']),
        }),
      ).toContain('not on');
      expect(
        await refuse([`${BROWSER}=${OTHER_RUN}`], {
          ...world.dependencies,
          readRunFailures: readRunFailures([], 'success'),
        }),
      ).toContain('did not fail');

      // A control whose base passed.
      const file = controlFile(false);
      expect(await refuse([`${BROWSER}=${file}`])).toContain('base did not fail');
      // A job the bound run did not fail.
      expect(await refuse([`Lint=${OTHER_RUN}`])).toContain('did not fail in run');
      // Nothing was approved by any of these: the first approval stands.
      const stillFirst = readExecutionSnapshot(world.state).operations[
        `delivery:${BRANCH}:${HEAD.slice(0, 12)}`
      ]?.approval;
      expect(stillFirst).toBeDefined();
    },
  );

  /** `directMerge` of the accepted request, the head's runs listed red and the provider reporting `observation`. */
  async function land(observation: CiEvidenceObservation) {
    const { world, second } = await prepareThenAcceptRed([`${BROWSER}=${OTHER_RUN}`]);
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
    const runner = branchRunner(
      sandbox,
      runsAnswer(REPOSITORY, HEAD, [{ head_sha: HEAD, conclusion: 'failure' }]),
    );
    writeFileSync(runner.messageFile, 'COR-1: Add widgets\n');
    return directMerge(
      {
        configPath,
        branch: BRANCH,
        head: HEAD,
        messageFile: runner.messageFile,
        intended: [],
        worktree: world.options.worktree,
        verification: {
          file: second.file,
          digest: second.digest,
          stateDirectory: world.state.stateDirectory,
        },
      },
      {
        runner: runner.runner,
        guards: () => ({ ok: true, failures: [] }),
        verification: {
          state: world.state,
          transport: redTransport(),
          ciProvider: { findRuns: async () => [observation] },
        },
      },
    );
  }

  scenarios.scenario('directMerge lands a covered red run (AC2)', async () => {
    expect(await land(RED)).toMatchObject({ failedStep: null, merged: true });
  });

  scenarios.scenario(
    'directMerge refuses a red run with a failed job no entry covers (AC2)',
    async () => {
      const refused = await land({
        ...RED,
        failedJobs: [BROWSER, 'Unit tests (lane 3)', 'Evidence aggregate'],
      });
      expect(refused.failedStep).toBe('verification');
      expect(refused.detail).toContain('Unit tests (lane 3)');
    },
  );

  scenarios.scenario('accepts a control result file as evidence and pins its digest', async () => {
    const world = await setup();
    await prepare(world.options, world.dependencies);
    world.observed.runs = [RED];
    const file = controlFile(true);
    const text = readFileSync(file, 'utf8');
    const result = await prepare(
      { ...world.options, sharedFailures: [`${BROWSER}=${file}`] },
      world.dependencies,
    );
    const request = loadDeliveryVerification(
      { file: result.file, digest: result.digest, stateDirectory: world.state.stateDirectory },
      { state: world.state },
    ).request;
    expect(request.sharedFailures?.[0]?.evidence).toEqual({
      kind: 'control',
      file,
      sha256: digest(text),
    });
  });
});

await scenarios.settled();
