import { afterAll, expect } from 'bun:test';
import { zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { throwingRejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';

import { createGitHubCiEvidenceProvider, type GitReader } from './ci-evidence-github.ts';
import { runCiEvidence } from './ci-evidence-run.ts';
import { createCiEvidenceWorkflowReceipt } from './ci-evidence-workflow.ts';
import {
  ciEvidenceRequestKey,
  reconcileCiEvidenceRequest,
  type CiEvidenceRequest,
} from './ci-evidence.ts';
import type { RawCommandResponse } from './evidence-provider.ts';
import { createExecutionStateStore } from './execution-state.ts';
import { createScenarios } from './scenario.test-support.ts';

const encode = (value: unknown) => ({
  exitCode: 0,
  stdout: new TextEncoder().encode(JSON.stringify(value)),
  stderr: new Uint8Array(),
});
const directories: string[] = [];
const scratch = join(process.cwd(), 'tmp/chef/p07-evidence');
mkdirSync(scratch, { recursive: true });
const scenarios = createScenarios();

function request(overrides: Partial<CiEvidenceRequest> = {}): CiEvidenceRequest {
  const value = {
    repository: 'acme/widgets',
    resource: 'COR-7',
    base: 'b'.repeat(40),
    candidate: 'c'.repeat(40),
    integrationTree: 'd'.repeat(40),
    verificationPlanDigest: 'e'.repeat(64),
    workflow: 'Main',
    workflowPath: '.github/workflows/main.yml',
    workflowRevision: 'a'.repeat(40),
    event: 'workflow_dispatch' as const,
    ...overrides,
  };
  return { ...value, requestKey: ciEvidenceRequestKey(value) };
}

function fixture(
  input: CiEvidenceRequest,
  options: {
    pullRequest?: boolean;
    fastTrack?: boolean;
    invalidParents?: boolean;
    missingLocalMerge?: boolean;
    inheritedJob?: 'success' | 'failure';
    failedJob?: boolean;
    skippedRequired?: boolean;
    visualNightly?: 'success' | 'skipped' | 'failure';
    heavySuites?: 'success' | 'skipped' | 'failure';
    pullRequestMetadata?: 'missing' | 'stale';
    oversized?: boolean;
    expands?: boolean;
    runConclusion?: string;
    attemptJobs?: { name: string; status?: string; conclusion: string }[];
    runStatus?: string;
    /** Answers a command in place of the fixture; `undefined` falls through to it. */
    answer?: (argv: string[]) => RawCommandResponse | undefined;
  } = {},
) {
  const checkedRevision = options.pullRequest ? 'f'.repeat(40) : input.candidate;
  const runName = input.event === 'workflow_dispatch' ? `P07 ${input.requestKey}` : input.workflow;
  const reportDirectory = options.pullRequest
    ? mkdtempSync(join(scratch, 'github-junit-'))
    : undefined;
  if (reportDirectory !== undefined) {
    directories.push(reportDirectory);
    const junitDirectory = join(reportDirectory, 'test-output', 'junit');
    mkdirSync(junitDirectory, { recursive: true });
    writeFileSync(
      join(junitDirectory, 'tests.xml'),
      '<testsuite><testcase name="passes" file="scripts/chef/ci-evidence-github.integration.test.ts" /></testsuite>',
    );
  }
  const produced = createCiEvidenceWorkflowReceipt({
    environment: {
      GITHUB_REPOSITORY: input.repository,
      GITHUB_EVENT_NAME: input.event,
      GITHUB_WORKFLOW_REF: `${input.repository}/${input.workflowPath}@${input.workflowRevision}`,
      GITHUB_WORKFLOW_SHA: input.workflowRevision,
      GITHUB_RUN_ID: '17',
      GITHUB_RUN_ATTEMPT: '2',
      VERIFICATION_REQUEST: input.requestKey,
      VERIFICATION_PLAN: input.verificationPlanDigest,
      VERIFICATION_BASE: input.base,
      CI_EVIDENCE_NEEDS: options.pullRequest
        ? JSON.stringify({
            static: { result: 'success' },
            workspaces: { result: 'success' },
            tests: { result: options.fastTrack ? 'skipped' : 'success' },
          })
        : JSON.stringify({
            aggregate: { result: 'success' },
            ...(options.visualNightly ? { 'visual-fixture-nightly': { result: 'skipped' } } : {}),
            ...(options.heavySuites
              ? { 'tests-slow': { result: 'skipped' }, browser: { result: 'skipped' } }
              : {}),
          }),
      CI_EVIDENCE_EXPECTED_JOBS: options.pullRequest
        ? '["static","workspaces","tests"]'
        : JSON.stringify([
            'aggregate',
            ...(options.visualNightly ? ['visual-fixture-nightly'] : []),
            ...(options.heavySuites ? ['tests-slow', 'browser'] : []),
          ]),
      ...(options.visualNightly || options.heavySuites
        ? {
            CI_EVIDENCE_NOT_APPLICABLE: JSON.stringify([
              ...(options.visualNightly ? ['visual-fixture-nightly'] : []),
              ...(options.heavySuites ? ['tests-slow', 'browser'] : []),
            ]),
          }
        : {}),
      ...(options.fastTrack ? { CI_EVIDENCE_NOT_APPLICABLE: '["tests"]' } : {}),
      ...(reportDirectory === undefined
        ? {}
        : { CI_EVIDENCE_TEST_REPORT_DIRECTORY: reportDirectory }),
    },
    eventPayload: options.pullRequest
      ? { pull_request: { base: { sha: input.base }, head: { sha: input.candidate } } }
      : {},
    git(command) {
      if (command.join(' ') === 'git rev-parse HEAD')
        return { code: 0, stdout: `${checkedRevision}\n` };
      if (command.join(' ') === 'git rev-parse HEAD^1')
        return { code: 0, stdout: `${input.base}\n` };
      if (command.join(' ') === 'git rev-parse HEAD^2')
        return { code: 0, stdout: `${input.candidate}\n` };
      if (command.join(' ') === 'git rev-parse HEAD^{tree}')
        return { code: 0, stdout: `${input.integrationTree}\n` };
      throw new Error(`unexpected producer Git command: ${command.join(' ')}`);
    },
  });
  const archive = zipSync({
    'ci-evidence-receipt.json': options.expands
      ? new Uint8Array(65 * 1024).fill(32)
      : new TextEncoder().encode(JSON.stringify(produced)),
  });
  const digest = `sha256:${createHash('sha256').update(archive).digest('hex')}`;
  const commands: string[][] = [];
  const git: GitReader = {
    tree(revision) {
      return revision === checkedRevision && !options.missingLocalMerge
        ? input.integrationTree
        : undefined;
    },
    parents(revision) {
      if (revision !== checkedRevision) return undefined;
      return options.invalidParents ? [input.candidate, input.base] : [input.base, input.candidate];
    },
  };
  const provider = createGitHubCiEvidenceProvider({
    repository: input.repository,
    dispatchRef: 'candidate-branch',
    preflight: () => {},
    git,
    raw: {
      run(argv) {
        commands.push(argv);
        const answered = options.answer?.(argv);
        if (answered !== undefined) return answered;
        const path = argv.at(-1) ?? '';
        if (argv.slice(0, 3).join(' ') === 'gh workflow run')
          return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
        if (path.includes(`/workflows/${input.workflowPath.split('/').at(-1)}/runs?`))
          return encode({
            total_count: 1,
            workflow_runs: [
              {
                id: 17,
                event: input.event,
                head_sha: input.candidate,
                name: runName,
                path: input.workflowPath,
                display_title: `P07 ${input.requestKey}`,
                run_attempt: 2,
                status: options.runStatus ?? 'completed',
                ...(options.pullRequest
                  ? {
                      pull_requests:
                        options.pullRequestMetadata === 'missing'
                          ? []
                          : [
                              {
                                head: { sha: input.candidate },
                                base: {
                                  sha:
                                    options.pullRequestMetadata === 'stale'
                                      ? '9'.repeat(40)
                                      : input.base,
                                },
                              },
                            ],
                    }
                  : {}),
              },
            ],
          });
        if (path.endsWith('/runs/17'))
          return encode({
            repository: { full_name: input.repository },
            head_sha: input.candidate,
            status: 'completed',
            conclusion: options.runConclusion ?? 'success',
            name: runName,
            workflow_id: 72,
            path: input.workflowPath,
            event: input.event,
            run_attempt: 2,
          });
        if (path.endsWith('/actions/workflows/72')) {
          return encode({ id: 72, name: input.workflow, path: input.workflowPath });
        }
        if (path.endsWith('/git/ref/heads/candidate-branch'))
          return encode({ object: { sha: input.candidate } });
        if (path.endsWith(`/git/commits/${checkedRevision}`)) {
          const parents = options.invalidParents
            ? [input.candidate, input.base]
            : [input.base, input.candidate];
          return encode({
            sha: checkedRevision,
            tree: { sha: input.integrationTree },
            parents: parents.map((sha) => ({ sha })),
          });
        }
        if (path.endsWith('/runs/17/jobs?filter=all&per_page=100&page=1')) {
          const jobs =
            options.inheritedJob === undefined
              ? []
              : [
                  {
                    id: 8,
                    run_id: 17,
                    run_attempt: 1,
                    head_sha: input.candidate,
                    name: 'Retained test shard',
                    status: 'completed',
                    conclusion: options.inheritedJob,
                  },
                ];
          return encode({ total_count: jobs.length, jobs });
        }
        if (path.endsWith('/runs/17/artifacts?per_page=100&page=1'))
          return encode({
            total_count: 1,
            artifacts: [
              {
                id: 51,
                name: 'ci-evidence-receipt-2',
                digest,
                expired: false,
                size_in_bytes: options.oversized ? 65 * 1024 : archive.length,
              },
            ],
          });
        if (path.endsWith('/artifacts/51/zip'))
          return { exitCode: 0, stdout: archive, stderr: new Uint8Array() };
        if (path.endsWith('/runs/17/attempts/2/jobs?per_page=100&page=1') && options.attemptJobs)
          return encode({
            total_count: options.attemptJobs.length,
            jobs: options.attemptJobs.map((job, index) => ({
              id: 100 + index,
              status: 'completed',
              ...job,
            })),
          });
        if (path.endsWith('/runs/17/attempts/2/jobs?per_page=100&page=1'))
          return encode({
            total_count:
              1 +
              (options.pullRequest ? 3 : 0) +
              (options.skippedRequired ? 1 : 0) +
              (options.visualNightly ? 1 : 0) +
              (options.heavySuites ? 2 : 0),
            jobs: [
              {
                id: 9,
                name: 'Evidence aggregate',
                status: 'completed',
                conclusion: options.failedJob ? 'failure' : 'success',
              },
              ...(options.pullRequest
                ? [
                    'Format and root checks',
                    'Affected workspaces lint and type-check',
                    'Affected fast-lane tests',
                  ].map((name, index) => ({
                    id: 11 + index,
                    name,
                    status: 'completed',
                    conclusion: options.fastTrack && index === 2 ? 'skipped' : 'success',
                  }))
                : []),
              ...(options.skippedRequired
                ? [
                    {
                      id: 10,
                      name: 'Root checks, scripts tests, audit',
                      status: 'completed',
                      conclusion: 'skipped',
                    },
                  ]
                : []),
              ...(options.visualNightly
                ? [
                    {
                      id: 15,
                      name: 'Visual fixture nightly',
                      status: 'completed',
                      conclusion: options.visualNightly,
                    },
                  ]
                : []),
              ...(options.heavySuites
                ? ['Slow and integration tests', 'Browser suites'].map((name, index) => ({
                    id: 16 + index,
                    name,
                    status: 'completed',
                    conclusion: options.heavySuites,
                  }))
                : []),
            ],
          });
        throw new Error(`unexpected GitHub command: ${argv.join(' ')}`);
      },
    },
  });
  return { commands, provider };
}

scenarios.scenario(
  'authenticates exact manual-request runs, receipt checkout, attempt jobs, and dispatch inputs',
  async () => {
    const input = request();
    const { commands, provider } = fixture(input);
    expect(await throwingRejectionOf(provider.dispatch(input))).toThrow(
      'fresh candidate preflight',
    );
    expect(commands.some((command) => command.slice(0, 3).join(' ') === 'gh workflow run')).toBe(
      false,
    );
    const runs = await provider.findRuns(input);
    expect(runs).toEqual([
      expect.objectContaining({
        id: 17,
        checkedRevision: input.candidate,
        checkedTree: input.integrationTree,
        jobs: ['Evidence aggregate'],
      }),
    ]);
    await provider.preflight?.(input);
    await provider.dispatch(input);
    expect(commands.at(-1)).toEqual([
      'gh',
      'workflow',
      'run',
      'main.yml',
      '--repo',
      input.repository,
      '--ref',
      'candidate-branch',
      '-f',
      `verification_request=${input.requestKey}`,
      '-f',
      `verification_plan=${input.verificationPlanDigest}`,
      '-f',
      `verification_base=${input.base}`,
      '-f',
      `chef_candidate=${input.candidate}`,
    ]);
  },
);

const failedCommand = (stderr: string, stdout = ''): RawCommandResponse => ({
  exitCode: 1,
  stdout: new TextEncoder().encode(stdout),
  stderr: new TextEncoder().encode(stderr),
});
const sends = (commands: string[][]) =>
  commands.filter((command) => command.slice(0, 3).join(' ') === 'gh workflow run').length;

/** The real provider over a request with no run listed, and one `fault` that can be lifted. */
function unlisted(fault: (argv: string[]) => RawCommandResponse | undefined) {
  const input = request();
  let faulty = true;
  const { commands, provider } = fixture(input, {
    answer: (argv) =>
      argv.at(-1)?.includes('/workflows/main.yml/runs?')
        ? encode({ total_count: 0, workflow_runs: [] })
        : faulty
          ? fault(argv)
          : undefined,
  });
  const stateDirectory = mkdtempSync(join(scratch, 'github-unsent-'));
  directories.push(stateDirectory);
  const state = createExecutionStateStore({ stateDirectory, hostId: 'p07-github-fixture' });
  const store = { ...state, requestPath: join(stateDirectory, 'ci-evidence-requests.json') };
  return {
    commands,
    reconcile: () => reconcileCiEvidenceRequest(store, input, provider),
    lift: () => {
      faulty = false;
    },
  };
}

const onRefRead = (response: RawCommandResponse) => (argv: string[]) =>
  argv.at(-1)?.endsWith('/git/ref/heads/candidate-branch') ? response : undefined;
const onSend = (response: RawCommandResponse) => (argv: string[]) =>
  argv.slice(0, 3).join(' ') === 'gh workflow run' ? response : undefined;
const limited = failedCommand(
  'gh: API rate limit exceeded (HTTP 403)',
  'HTTP/2.0 403 Forbidden\r\nx-ratelimit-remaining: 0\r\nx-ratelimit-reset: 1800000000\r\n\r\n{"message":"API rate limit exceeded"}',
);

// The ref read is the provider's last step before the send, so a failure there sent nothing.
scenarios.scenario(
  'a failure before the send leaves the request dispatchable, once (COR-3004)',
  async () => {
    const limit = unlisted(onRefRead(limited));
    expect(await throwingRejectionOf(limit.reconcile())).toThrow(
      'retry after 2027-01-15T08:00:00.000Z',
    );
    const unreadable = unlisted(onRefRead(failedCommand('gh: Server Error (HTTP 500)')));
    const moved = unlisted(onRefRead(encode({ object: { sha: '9'.repeat(40) } })));
    for (const attempt of [unreadable, moved])
      expect(await attempt.reconcile()).toMatchObject({ state: 'unresolved' });
    for (const attempt of [limit, unreadable, moved]) {
      expect(sends(attempt.commands)).toBe(0);
      attempt.lift();
      await attempt.reconcile();
      await attempt.reconcile();
      expect(sends(attempt.commands)).toBe(1);
    }
  },
);

scenarios.scenario('a failure of the send itself is never sent again (COR-3004)', async () => {
  for (const response of [failedCommand('could not create workflow dispatch event'), limited]) {
    const attempt = unlisted(onSend(response));
    expect(await attempt.reconcile()).toMatchObject({ state: 'unresolved' });
    attempt.lift();
    expect(await attempt.reconcile()).toMatchObject({ state: 'unresolved' });
    expect(sends(attempt.commands)).toBe(1);
  }
});

scenarios.scenario(
  'refuses a passing receipt when the authenticated aggregate job failed',
  async () => {
    const input = request();
    const { provider } = fixture(input, { failedJob: true });
    let error: unknown;
    try {
      await provider.findRuns(input);
    } catch (reason) {
      error = reason;
    }
    expect((error as Error).message).toContain('aggregate');
  },
);

scenarios.scenario(
  'only accepts a pull-request merge checkout whose two parents bind the base and candidate',
  async () => {
    const input = request({
      event: 'pull_request',
      workflow: 'Pull request',
      workflowPath: '.github/workflows/pull-request.yml',
      verificationPlanDigest: createHash('sha256')
        .update(
          JSON.stringify({
            version: 1,
            event: 'pull_request',
            workflowPath: '.github/workflows/pull-request.yml',
            workflowRevision: 'a'.repeat(40),
            jobs: ['static', 'tests', 'workspaces'],
          }),
        )
        .digest('hex'),
    });
    const accepted = fixture(input, { pullRequest: true });
    const acceptedRuns = await accepted.provider.findRuns(input);
    expect(acceptedRuns[0]).toHaveProperty('checkedRevision', 'f'.repeat(40));
    const remote = fixture(input, { pullRequest: true, missingLocalMerge: true });
    const remoteRuns = await remote.provider.findRuns(input);
    expect(remoteRuns[0]).toHaveProperty('checkedRevision', 'f'.repeat(40));
    const wrongRemote = fixture(input, {
      pullRequest: true,
      missingLocalMerge: true,
      invalidParents: true,
    });
    expect(await throwingRejectionOf(wrongRemote.provider.findRuns(input))).toThrow(
      'does not bind',
    );
    const rejected = fixture(input, { pullRequest: true, invalidParents: true });
    let error: unknown;
    try {
      await rejected.provider.findRuns(input);
    } catch (reason) {
      error = reason;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('does not bind');
  },
);

scenarios.scenario(
  'discovers one automatic pull-request receipt only after it binds its exact merge identity',
  async () => {
    const input = request({
      event: 'pull_request',
      workflow: 'Pull request',
      workflowPath: '.github/workflows/pull-request.yml',
      verificationPlanDigest: createHash('sha256')
        .update(
          JSON.stringify({
            version: 1,
            event: 'pull_request',
            workflowPath: '.github/workflows/pull-request.yml',
            workflowRevision: 'a'.repeat(40),
            jobs: ['static', 'tests', 'workspaces'],
          }),
        )
        .digest('hex'),
    });
    const accepted = fixture(input, { pullRequest: true });
    const runs = await accepted.provider.findAutomaticPullRequestRuns?.({
      repository: input.repository,
      resource: input.resource,
      base: input.base,
      candidate: input.candidate,
      integrationTree: input.integrationTree,
      workflow: input.workflow,
      workflowPath: input.workflowPath,
    });
    expect(runs).toHaveLength(1);
    expect(runs?.[0]).toMatchObject({
      checkedRevision: 'f'.repeat(40),
      base: input.base,
      head: input.candidate,
    });

    const active = fixture(input, { pullRequest: true, runStatus: 'in_progress' });
    const automaticRequest = {
      repository: input.repository,
      resource: input.resource,
      base: input.base,
      candidate: input.candidate,
      integrationTree: input.integrationTree,
      workflow: input.workflow,
      workflowPath: input.workflowPath,
    };
    expect(await active.provider.findAutomaticPullRequestRuns?.(automaticRequest)).toEqual([
      { state: 'pending', id: 17, attempt: 2 },
    ]);
    expect(
      await active.provider.findAutomaticPullRequestRuns?.({
        ...automaticRequest,
        base: '0'.repeat(40),
      }),
    ).toEqual([]);

    for (const pullRequestMetadata of ['missing', 'stale'] as const) {
      const labeled = fixture(input, { pullRequest: true, pullRequestMetadata });
      expect(await labeled.provider.findAutomaticPullRequestRuns?.(automaticRequest)).toEqual([
        expect.objectContaining({ base: input.base, head: input.candidate }),
      ]);
      expect(await labeled.provider.findRuns(input)).toEqual([
        expect.objectContaining({ base: input.base, head: input.candidate }),
      ]);
      expect(
        await labeled.provider.findAutomaticPullRequestRuns?.({
          ...automaticRequest,
          base: '0'.repeat(40),
        }),
      ).toEqual([]);
    }

    const fastTrack = fixture(input, {
      pullRequest: true,
      pullRequestMetadata: 'missing',
      fastTrack: true,
    });
    expect(await fastTrack.provider.findAutomaticPullRequestRuns?.(automaticRequest)).toEqual([]);
    expect(await fastTrack.provider.findRuns(input)).toEqual([]);

    const wrong = fixture(input, { pullRequest: true, invalidParents: true });
    expect(
      await wrong.provider.findAutomaticPullRequestRuns?.({
        repository: input.repository,
        resource: input.resource,
        base: input.base,
        candidate: input.candidate,
        integrationTree: input.integrationTree,
        workflow: input.workflow,
        workflowPath: input.workflowPath,
      }),
    ).toEqual([]);
  },
);

scenarios.scenario('binds retained successful jobs after a partial workflow rerun', async () => {
  const input = request();
  const retained = fixture(input, { inheritedJob: 'success' });
  const retainedRuns = await retained.provider.findRuns(input);
  expect(retainedRuns[0]).toHaveProperty('jobs', ['Evidence aggregate', 'Retained test shard']);
  const failed = fixture(input, { inheritedJob: 'failure' });
  expect(await throwingRejectionOf(failed.provider.findRuns(input))).toThrow('required job');
});

scenarios.scenario(
  'public reconciliation entrypoint binds authenticated provider evidence',
  async () => {
    const input = request();
    const { provider } = fixture(input);
    const stateDirectory = mkdtempSync(join(scratch, 'github-provider-'));
    directories.push(stateDirectory);
    const state = createExecutionStateStore({
      stateDirectory,
      hostId: 'p07-github-fixture',
    });
    const reconciliation = await reconcileCiEvidenceRequest(
      { ...state, requestPath: `${state.stateDirectory}/ci-evidence-requests.json` },
      input,
      provider,
    );
    expect(reconciliation.state).toBe('bound');
  },
);

scenarios.scenario('refuses oversized receipts before download or inflation', async () => {
  const input = request();
  for (const options of [{ oversized: true }, { expands: true }]) {
    const { provider, commands } = fixture(input, options);
    let error: unknown;
    try {
      await provider.findRuns(input);
    } catch (reason) {
      error = reason;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('bound');
    expect(commands.some((command) => command.at(-1)?.endsWith('/artifacts/51/zip'))).toBe(
      options.expands === true,
    );
  }
});

scenarios.scenario('keeps a canceled run distinct from an unavailable receipt', async () => {
  const input = request();
  const { provider, commands } = fixture(input, { runConclusion: 'cancelled' });
  const stateDirectory = mkdtempSync(join(scratch, 'github-canceled-'));
  directories.push(stateDirectory);
  const state = createExecutionStateStore({ stateDirectory, hostId: 'p07-github-fixture' });
  const store = { ...state, requestPath: join(state.stateDirectory, 'ci-evidence-requests.json') };
  const result = await reconcileCiEvidenceRequest(store, input, provider);
  expect(result).toEqual({
    state: 'canceled',
    requestKey: input.requestKey,
    runs: [{ state: 'canceled', id: 17, attempt: 2 }],
  });
  expect(commands.some((command) => command.at(-1)?.includes('/artifacts'))).toBe(false);
  const missing = await reconcileCiEvidenceRequest(store, input, {
    async findRuns() {
      return [];
    },
    async dispatch() {
      throw new Error('must never redispatch');
    },
  });
  expect(missing).toEqual(result);
});

// Hand-written approximation of run 46346106866's jobs (names abbreviated, not a recorded payload): real failures beside two cancelled end-to-end shards (COR-2931).
const CANCELLED_RUN_JOBS = [
  { name: 'Slow and integration tests', conclusion: 'failure' },
  { name: 'Chromium fixtures (3/4)', conclusion: 'failure' },
  { name: 'Interborough end-to-end (1/7)', conclusion: 'failure' },
  { name: 'Interborough end-to-end (2/7)', conclusion: 'cancelled' },
  { name: 'Interborough end-to-end (3/7)', conclusion: 'failure' },
  { name: 'Interborough end-to-end (4/7)', conclusion: 'cancelled' },
  { name: 'Unit tests (lane 1)', conclusion: 'success' },
  { name: 'Evidence aggregate', conclusion: 'skipped' },
];

scenarios.scenario(
  'a failed run with cancelled jobs still reports its failed jobs and names the unread ones',
  async () => {
    const input = request();
    const { provider } = fixture(input, {
      runConclusion: 'failure',
      attemptJobs: CANCELLED_RUN_JOBS,
    });
    const [run] = await provider.findRuns(input);
    expect(run).toEqual({
      state: 'failed',
      id: 17,
      attempt: 2,
      failedJobs: [
        'Chromium fixtures (3/4)',
        'Interborough end-to-end (1/7)',
        'Interborough end-to-end (3/7)',
        'Slow and integration tests',
      ],
      unreadJobs: ['Interborough end-to-end (2/7)', 'Interborough end-to-end (4/7)'],
    });
  },
);

scenarios.scenario('a failed run with an unfinished job reports no failed jobs', async () => {
  const input = request();
  const { provider } = fixture(input, {
    runConclusion: 'failure',
    attemptJobs: [
      { name: 'Slow and integration tests', conclusion: 'failure' },
      { name: 'Unit tests (lane 1)', status: 'in_progress', conclusion: '' },
    ],
  });
  expect(await provider.findRuns(input)).toEqual([{ state: 'failed', id: 17, attempt: 2 }]);
});

scenarios.scenario('request CLI reports the exact authenticated run', async () => {
  const input = request();
  const { provider } = fixture(input);
  const directory = mkdtempSync(join(scratch, 'github-cli-'));
  directories.push(directory);
  const requestFile = join(directory, 'request.json');
  writeFileSync(requestFile, JSON.stringify(input));
  const result = await runCiEvidence(
    ['--request', requestFile, '--state-directory', directory, '--ref', 'candidate-branch'],
    provider,
  );
  expect(result.code).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({
    state: 'bound',
    requestKey: input.requestKey,
    run: { id: 17, attempt: 2 },
  });
});

scenarios.scenario(
  'request CLI sends the frozen candidate to preflight without changing checkout',
  async () => {
    const input = request();
    const directory = mkdtempSync(join(scratch, 'github-cli-preflight-'));
    directories.push(directory);
    const requestFile = join(directory, 'request.json');
    writeFileSync(requestFile, JSON.stringify(input));
    let checked = '';
    const result = await runCiEvidence(
      ['--request', requestFile, '--state-directory', directory, '--ref', 'candidate-branch'],
      {
        findRuns: async () => [],
        preflight: async (request) => {
          checked = request.candidate;
        },
        dispatch: async () => {},
      },
    );
    expect(checked).toBe(input.candidate);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({
      state: 'unresolved',
      requestKey: input.requestKey,
    });
  },
);

scenarios.scenario('accepts the verified nightly-only skip in bound Main evidence', async () => {
  const input = request();
  const { provider } = fixture(input, { visualNightly: 'skipped' });
  const runs = await provider.findRuns(input);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    receiptJobs: { aggregate: 'success', 'visual-fixture-nightly': 'not-applicable' },
    jobs: ['Evidence aggregate'],
  });
});

scenarios.scenario(
  'refuses nightly-only skip claims that contradict the provider or omit required work',
  async () => {
    const input = request();
    for (const options of [
      { visualNightly: 'failure' },
      { visualNightly: 'success' },
      { visualNightly: 'skipped', skippedRequired: true },
    ] as const) {
      const { provider } = fixture(input, options);
      expect(await throwingRejectionOf(provider.findRuns(input))).toThrow('required job');
    }
    const other = request({ workflowPath: '.github/workflows/other.yml' });
    const { provider } = fixture(other, { visualNightly: 'skipped' });
    expect(await throwingRejectionOf(provider.findRuns(other))).toThrow('required job');
  },
);

scenarios.scenario(
  'accepts a delivery run that skipped the nightly-only suites, and nothing else',
  async () => {
    const input = request();
    for (const options of [
      { heavySuites: 'skipped' },
      { heavySuites: 'skipped', visualNightly: 'skipped' },
    ] as const) {
      const { provider } = fixture(input, options);
      const runs = await provider.findRuns(input);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        receiptJobs: { 'tests-slow': 'not-applicable', browser: 'not-applicable' },
      });
    }
    for (const options of [
      { heavySuites: 'failure' },
      { heavySuites: 'success' },
      { heavySuites: 'skipped', skippedRequired: true },
    ] as const) {
      const { provider } = fixture(input, options);
      expect(await throwingRejectionOf(provider.findRuns(input))).toThrow('required job');
    }
    const other = request({ workflowPath: '.github/workflows/other.yml' });
    const { provider } = fixture(other, { heavySuites: 'skipped' });
    expect(await throwingRejectionOf(provider.findRuns(other))).toThrow('required job');
  },
);

scenarios.scenario(
  'refuses a green aggregate when a required provider job was skipped',
  async () => {
    const input = request();
    const { provider } = fixture(input, { skippedRequired: true });
    let error: unknown;
    try {
      await provider.findRuns(input);
    } catch (reason) {
      error = reason;
    }
    expect((error as Error).message).toContain('required job');
  },
);

await scenarios.settled();

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});
