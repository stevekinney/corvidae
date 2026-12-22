#!/usr/bin/env bun
// Chef targeted run: builds, validates and dispatches `targeted-checks.yml` for a correction round,
// so a mistyped fixture slug or spec path is refused here, with the valid choices listed, instead
// of after a runner has started. With no input given, it derives each one from
// `git diff --name-only origin/main...HEAD` through the evidence plan (`evidence-plan.ts`):
//
//   fixture components  every manifest slug on a token change, otherwise the changed components'
//   fixture specs       specs that name a changed component, and changed specs
//   e2e specs           specs that reference a changed route or test id, or the whole Interborough
//                       suite for a Cinder change, as `tests/e2e/*.spec.ts`
//   unit lanes          every lane of the plan (a workspace, its test files, its bunfig; the root,
//                       workspace `.`, runs its `scripts/` files through `bun scripts/bun-test.ts`),
//                       sent as the `unit_lanes` JSON list the workflow runs as a matrix. A list
//                       of exact paths that exceeds the input limit, or a plan that wants a
//                       whole suite, sets `requires_full_run` under the rule
//                       "plan exceeds one targeted dispatch" and dispatches `main.yml`: nothing is
//                       dropped, and only a plan dispatched whole carries a `plan_digest`
//   isolated lanes      each directly changed slow or integration test, one file through its
//                       owning `test:slow` or root `test:self:slow` invocation
//
// The valid slugs are the ones `components-sweep.playwright.ts` accepts: the generated manifest's, which
// this script regenerates first with `prepare-manifest.ts`. The slug check is the workflow's own
// `parseComponentFilter`.
//
// Usage:
//   bun scripts/chef/targeted-run.ts [--worktree <path>] [--ref <branch>] [--fixture-components a,b]
//       [--fixture-spec <path>]... [--e2e-spec <path>]... [--unit-workspace <dir>]
//       [--unit-path <path>]... [--unit-config <file>] [--dry-run] [--json]
//       [--approve <file> --head <sha> --review-ref <reference> | --decision <file> |
//        --required-check <criterion> --head <sha>]
//   bun scripts/chef/targeted-run.ts --ref <branch> --verification-request <key>
//       --verification-plan <sha256> --verification-base <sha> [--dry-run] [--json]
//
// The second form dispatches the one `main.yml` run a delivery request binds: the three inputs are
// the ones `ci-evidence-github.ts` sends and `main.yml` records in its receipt, and the run's name
// becomes `P07 <key>`. It always dispatches `main.yml` whatever the diff, takes no other input, and
// plans nothing. The CLI form previews only. `delivery-request.ts prepare` dispatches it.
//
// Plan with --dry-run. A coordinator records the reviewed plan with
// --approve <new-decision.json> --head <full SHA> --review-ref <local evidence reference>.
// Repeat the same plan arguments with --decision <file> to dispatch.
// Named required checks may instead use --required-check COR-<n>:<criterion> --head <full SHA>
// with explicit lanes. Required full verification uses delivery-request.ts prepare.
// A plan that sets `requires_full_run` (a one-way door, the whole Interborough suite, or every
// fixture slug: none fits a targeted job's 30 minutes) dispatches `main.yml`, the sharded full run,
// instead, and says so; this script is the one dispatcher of `main.yml` on a branch. Explicit
// inputs always dispatch `targeted-checks.yml`. A newer dispatch on a ref cancels the older one.
// With `--json` it prints
// `{ ref, inputs, command, requiresFullRun }`; `requiresFullRun` is the plan's full-run flag
// (one-way doors and whole-suite plans), computed the same way for explicit inputs. Exit codes: 0 dispatched (or printed), 2 invalid input,
// with nothing dispatched; 1 a GitHub rate limit on the candidate preflight, with its retry time.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import { fixtureSlugsAtRevision } from '../../components/examples/browser/fixture-support/scripts/visual-diff-selection.ts';
import { candidatePreflight } from './candidate-preflight.ts';
import { bindCandidateDispatch } from './discretionary-ci-decision.ts';
import { GitHubRateLimitError } from './github-rate-limit.ts';
import { loadRepositoryConfig } from './repository-config.ts';

import {
  changedFiles,
  MANIFEST_PATH,
  manifestSlugs,
  preparedSlugs,
  REPOSITORY_ROOT,
  repositoryContext,
  visualDiff,
} from './evidence-plan.ts';
import { changedPaths, landingPlan } from './landing-plan.ts';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  type Runner,
  shellQuote,
  UsageError,
} from './process-runner.ts';
import {
  inputsFromPlan,
  OVERSIZE_RULE,
  routeBrowserFixtures,
  type TargetedDependencies,
  type TargetedInputs,
  type UnitLane,
  unitLaneOverflow,
  validateInputs,
} from './targeted-inputs.ts';
import {
  comparedFixtureSlugs,
  computeEvidencePlan,
  type MissingCapture,
  needsFixtureInventory,
  oneWayDoorMatches,
  type VisualComparison,
  wholeSuiteMatches,
} from './verification-plan.ts';

export { UsageError };

/** The `gh workflow run` command for `inputs`; only inputs that name something are passed. */
export function buildCommand(ref: string, inputs: TargetedInputs, planDigest = ''): string[] {
  const command = ['gh', 'workflow', 'run', 'targeted-checks.yml', '--ref', ref];
  const add = (name: string, value: string): void => {
    if (value !== '') command.push('-f', `${name}=${value}`);
  };
  // The run's name carries this digest; landing (`landing-evidence.ts`) accepts the run as coverage
  // only for the plan it computes itself from the same diff (`landing-plan.ts`).
  add('plan_digest', planDigest);
  add('fixture_components', inputs.fixtureComponents.join(','));
  add('fixture_specs', inputs.fixtureSpecs.join(' '));
  add('e2e_specs', inputs.e2eSpecs.join(' '));
  // Every lane, as the JSON list the workflow runs as a matrix.
  add('unit_lanes', inputs.unitLanes.length === 0 ? '' : JSON.stringify(inputs.unitLanes));
  add(
    'isolated_lanes',
    (inputs.isolatedLanes ?? []).length === 0 ? '' : JSON.stringify(inputs.isolatedLanes),
  );
  return command;
}

/**
 * The identity a delivery request binds to its `main.yml` run: `main.yml`'s three
 * `workflow_dispatch` inputs, which its run name and evidence receipt carry.
 */
export interface VerificationBinding {
  /** `ciEvidenceRequestKey` of the request's CI evidence identity. */
  request: string;
  /** `batchVerificationPlanDigest` of the request's members. */
  plan: string;
  /** The candidate's base commit. */
  base: string;
  candidate?: string;
}

/** Why `binding` is not a well-formed one, or `undefined` when it is. */
function bindingProblem(binding: VerificationBinding): string | undefined {
  if (!/^[0-9a-f]{64}$/.test(binding.request))
    return '--verification-request must be a SHA-256 request key.';
  if (!/^[0-9a-f]{64}$/.test(binding.plan)) return '--verification-plan must be a SHA-256 digest.';
  if (!/^[0-9a-f]{40}$/.test(binding.base)) return '--verification-base must be a commit SHA.';
  if (binding.candidate !== undefined && !/^[0-9a-f]{40}$/.test(binding.candidate))
    return 'candidate must be a full commit SHA.';
  return undefined;
}

/**
 * The full sharded run. A plan that requires one dispatches this, never `targeted-checks.yml`. With
 * a binding it carries the three inputs a delivery request pins (`main.yml` `on.workflow_dispatch`)
 * and leaves the nightly-only suites to the nightly (owner decision, 2026-12-01). Without one it is
 * the run a one-way door or whole-suite plan asked for, so it sets `heavy_suites` and runs them.
 */
export function buildFullRunCommand(ref: string, binding?: VerificationBinding): string[] {
  const command = ['gh', 'workflow', 'run', 'main.yml', '--ref', ref];
  if (binding === undefined) command.push('-f', 'heavy_suites=true');
  if (binding !== undefined)
    command.push(
      '-f',
      `verification_request=${binding.request}`,
      '-f',
      `verification_plan=${binding.plan}`,
      '-f',
      `verification_base=${binding.base}`,
    );
  if (binding?.candidate !== undefined) command.push('-f', `chef_candidate=${binding.candidate}`);
  return command;
}

/**
 * Dispatches the bound `main.yml` run, once. It is the dispatcher `delivery-request.ts` uses.
 * `ci-evidence-github.ts`'s provider `dispatch` sends the same three inputs and is reached only by
 * `ci-evidence-run.ts`; sending one head's run through both would dispatch it twice. Throws a
 * `UsageError` for a malformed binding or a failed dispatch.
 */
export function dispatchVerificationRun(
  runner: Runner,
  ref: string,
  binding: VerificationBinding,
  options: { cwd?: string; dryRun?: boolean } = {},
): { command: string[]; printed: string } {
  const problem = bindingProblem(binding);
  if (problem !== undefined) throw new UsageError(problem);
  if (!/^[\w./-]+$/.test(ref)) throw new UsageError(`'${ref}' is not a branch name.`);
  const command = buildFullRunCommand(ref, binding);
  if (options.dryRun === true) return { command, printed: '' };
  if (binding.candidate === undefined)
    throw new UsageError('A bound dispatch needs the exact candidate.');
  const result = runner(command, options.cwd === undefined ? undefined : { cwd: options.cwd });
  if (result.code !== 0)
    throw new UsageError(`gh workflow run failed: ${result.stderr.trim().split('\n')[0] ?? ''}`);
  return { command, printed: `${result.stdout}${result.stderr}`.trim() };
}

function emptyInputs(): TargetedInputs {
  return {
    fixtureComponents: [],
    fixtureSpecs: [],
    e2eSpecs: [],
    unitLanes: [],
    isolatedLanes: [],
  };
}

function git(runner: Runner, args: string[]): string {
  const result = runner([
    'git',
    ...(args[0] === 'status' ? ['-c', 'core.fsmonitor=false'] : []),
    ...args,
  ]);
  if (result.code !== 0)
    throw new UsageError(
      `git ${args[0] ?? ''} failed: ${result.stderr.trim().split('\n')[0] ?? ''}`,
    );
  return result.stdout.trim();
}

/**
 * The branch a run dispatches against when `--ref` is absent: the remote branch the current branch
 * tracks, by its name on the remote, else the local name. A worker's local branch often tracks, or
 * is pushed as, a differently named remote branch; the workflow only runs on a remote one.
 */
export function currentBranchRef(runner: Runner): string {
  const local = git(runner, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const merge = runner(['git', 'config', '--get', `branch.${local}.merge`]);
  const upstream = merge.code === 0 ? merge.stdout.trim().replace(/^refs\/heads\//, '') : '';
  return upstream === '' ? local : upstream;
}

function targetedOptions(argv: string[]) {
  return parseOptions(argv, {
    values: [
      'ref',
      'worktree',
      'approve',
      'decision',
      'head',
      'review-ref',
      'required-check',
      'fixture-components',
      'unit-workspace',
      'unit-config',
      'verification-request',
      'verification-plan',
      'verification-base',
    ],
    repeated: ['fixture-spec', 'e2e-spec', 'unit-path'],
    flags: ['dry-run', 'json'],
  });
}

type BranchDependencies = TargetedDependencies & {
  previousSlugs?: (base: string) => ReadonlySet<string>;
};

function localDependencies(worktree: string): BranchDependencies {
  return {
    runner: (command, options) =>
      defaultRunner(command, {
        ...options,
        cwd: command[0] === 'git' ? worktree : (options?.cwd ?? REPOSITORY_ROOT),
      }),
    exists: (path) => existsSync(resolve(worktree, path)),
    knownSlugs: () => {
      if (worktree !== REPOSITORY_ROOT) {
        const manifest = resolve(worktree, relative(REPOSITORY_ROOT, MANIFEST_PATH));
        if (!existsSync(manifest))
          throw new UsageError(
            'The candidate fixture manifest is missing. Run the worker’s focused checks first.',
          );
        return manifestSlugs(manifest);
      }
      return preparedSlugs((command, options) =>
        defaultRunner(command, { ...options, cwd: REPOSITORY_ROOT }),
      );
    },
    context: (known) => repositoryContext(worktree, known),
    previousSlugs: (base) => fixtureSlugsAtRevision(defaultRunner, base, worktree),
  };
}

export function run(
  argv: string[],
  dependencies: BranchDependencies,
): { code: number; output: string; notes: string[] } {
  return runTargeted(targetedOptions(argv), dependencies);
}

function runTargeted(
  parsed: ReturnType<typeof targetedOptions>,
  dependencies: BranchDependencies,
): { code: number; output: string; notes: string[] } {
  if (parsed.positionals.length > 0)
    throw new UsageError('targeted-run.ts takes options only; see its header.');
  const worktree = resolve(parsed.values['worktree'] ?? process.cwd());
  const { runner } = dependencies;
  const dryRun = parsed.flags.has('dry-run');
  const approvalPath = parsed.values['approve'];
  const decisionPath = parsed.values['decision'];
  const expectedHead = parsed.values['head'];
  const reviewReference = parsed.values['review-ref'];
  const requiredCheck = parsed.values['required-check'];
  if (
    dryRun &&
    [approvalPath, decisionPath, expectedHead, reviewReference, requiredCheck].some(
      (value) => value !== undefined,
    )
  )
    throw new UsageError(
      '--dry-run only plans CI. Supply decision options on a separate invocation.',
    );
  if (approvalPath === undefined && reviewReference !== undefined)
    throw new UsageError('--review-ref belongs to --approve.');
  if (approvalPath === undefined && requiredCheck === undefined && expectedHead !== undefined)
    throw new UsageError('--head belongs to --approve or --required-check.');
  const bindingValues = ['verification-request', 'verification-plan', 'verification-base'];
  if (bindingValues.some((name) => parsed.values[name] !== undefined)) {
    if (!dryRun)
      throw new UsageError(
        'Use delivery-request.ts prepare for required, bound Main verification.',
      );
    const ref = parsed.values['ref'];
    const others = [
      'fixture-components',
      'unit-workspace',
      'unit-config',
      'fixture-spec',
      'e2e-spec',
      'unit-path',
    ].filter((name) => parsed.values[name] !== undefined || parsed.repeated[name] !== undefined);
    if (ref === undefined)
      throw new UsageError('--verification-* needs --ref: a bound run is dispatched on a branch.');
    if (bindingValues.some((name) => parsed.values[name] === undefined))
      throw new UsageError(
        '--verification-request, --verification-plan and --verification-base go together.',
      );
    if (others.length > 0)
      throw new UsageError(
        `--verification-* dispatches main.yml and takes no ${others.map((name) => `--${name}`).join(', ')}.`,
      );
    const binding: VerificationBinding = {
      request: parsed.values['verification-request'] ?? '',
      plan: parsed.values['verification-plan'] ?? '',
      base: parsed.values['verification-base'] ?? '',
    };
    const dispatched = dispatchVerificationRun(runner, ref, binding, {
      dryRun: parsed.flags.has('dry-run'),
    });
    return {
      code: 0,
      output: parsed.flags.has('json')
        ? JSON.stringify({
            ref,
            inputs: emptyInputs(),
            command: dispatched.command,
            requiresFullRun: true,
          })
        : dispatched.command.map(shellQuote).join(' ') +
          '\n# Dispatching main.yml, bound to the delivery request (verification inputs above).',
      notes: dispatched.printed === '' ? [] : [`dispatched: ${dispatched.printed.split('\n')[0]}`],
    };
  }
  const explicit: TargetedInputs = {
    fixtureComponents: (parsed.values['fixture-components'] ?? '')
      .split(',')
      .map((slug) => slug.trim())
      .filter((slug) => slug !== ''),
    fixtureSpecs: parsed.repeated['fixture-spec'] ?? [],
    e2eSpecs: parsed.repeated['e2e-spec'] ?? [],
    unitLanes: [],
    isolatedLanes: [],
  };
  // The command line names one unit lane: `--unit-workspace`, its `--unit-path`s and its config.
  const explicitLane: UnitLane = {
    workspace: parsed.values['unit-workspace'] ?? '',
    paths: parsed.repeated['unit-path'] ?? [],
    config: parsed.values['unit-config'] ?? '',
  };
  if (explicitLane.workspace !== '' || explicitLane.paths.length > 0 || explicitLane.config !== '')
    explicit.unitLanes = routeBrowserFixtures([explicitLane]);
  const given =
    explicit.fixtureComponents.length +
      explicit.fixtureSpecs.length +
      explicit.e2eSpecs.length +
      explicitLane.paths.length >
    0;
  // A deleted file has nothing executable, but it still selects the delivery tier.
  const changed = changedFiles(runner, 'origin/main');
  const allChanged = changedPaths(runner, worktree, 'origin/main', 'HEAD');
  if (typeof allChanged === 'string') throw new UsageError(allChanged);
  const notes: string[] = [];
  let inputs = explicit;
  let visualComparisons: VisualComparison[] = [];
  let missingCaptures: MissingCapture[] = [];
  let requiresFullRun = [...oneWayDoorMatches(allChanged), ...wholeSuiteMatches(allChanged)];
  let fullDispatch = false;
  if (!given) {
    const slugs = dependencies.knownSlugs();
    const visual = visualDiff(runner, worktree, 'origin/main');
    const previous = needsFixtureInventory(visual.paths)
      ? (dependencies.previousSlugs?.(visual.base) ?? slugs)
      : slugs;
    const available = new Set([...slugs, ...previous]);
    const compared = comparedFixtureSlugs(visual.paths, available, true);
    const unavailable = compared.filter((slug) => !slugs.has(slug));
    if (unavailable.length > 0)
      notes.push(
        `fixture comparison still requires base-only components: ${unavailable.join(', ')}`,
      );
    const plan = computeEvidencePlan(changed, dependencies.context(slugs), {
      paths: visual.paths,
      slugs: available,
    });
    visualComparisons = plan.visual_comparisons;
    // A comparison needs a specification the hosted capture registry lists. Say so now, before any
    // hosted comparison is requested, rather than after the workflow rejects the name.
    missingCaptures = plan.missing_visual_captures;
    for (const { route, data, unregistered } of missingCaptures)
      notes.push(
        `no registered capture renders ${route} (data ${data}): a hosted comparison cannot be planned for it; outside the registry: ${unregistered.join(' ') || 'none'}`,
      );
    requiresFullRun = [...requiresFullRun, ...plan.full_run_rules];
    const mapped = inputsFromPlan({
      ...plan,
      fixture_slugs: plan.fixture_slugs.filter((slug) => slugs.has(slug)),
    });
    // A plan that needs a one-way-door check, the whole Interborough suite or every fixture slug
    // does not fit the targeted workflow's single jobs: the sharded `main.yml` runs it. So does a
    // plan the dispatch would have to truncate: every lane is dispatched, or none is.
    if (mapped.undispatchable.length > 0)
      requiresFullRun = [
        ...requiresFullRun,
        { rule: OVERSIZE_RULE, path: mapped.undispatchable.join('; ') },
      ];
    fullDispatch = requiresFullRun.length > 0 || mapped.undispatchable.length > 0;
    inputs = fullDispatch
      ? emptyInputs()
      : explicitLane.config === ''
        ? mapped.inputs
        : {
            ...mapped.inputs,
            unitLanes: mapped.inputs.unitLanes.map((lane) =>
              lane.workspace === '.' ? lane : { ...lane, config: explicitLane.config },
            ),
          };
    if (explicitLane.config !== '' && explicitLane.workspace === '' && fullDispatch)
      notes.push('--unit-config is ignored: the plan dispatches the full run');
  }
  const ref = parsed.values['ref'] ?? currentBranchRef(runner);
  if (!/^[\w./-]+$/.test(ref)) throw new UsageError(`'${ref}' is not a branch name.`);
  const problems = validateInputs(inputs, dependencies);
  if (problems.length > 0) throw new UsageError(problems.join('\n'));
  if (given) {
    const overflow = unitLaneOverflow(inputs.unitLanes);
    if (overflow !== undefined) {
      requiresFullRun.push({ rule: OVERSIZE_RULE, path: overflow });
      fullDispatch = true;
      inputs = emptyInputs();
    }
  }
  // The digest names the diff with every status, deletions included, as landing reads it. Only a
  // plan dispatched whole carries one: an explicit selection names no plan, and a plan that does
  // not fit goes to the full run, so no targeted run ever covers a truncated plan.
  const planDigest = given || fullDispatch ? '' : landingPlan(allChanged).digest;
  const planCommand = fullDispatch
    ? buildFullRunCommand(ref)
    : buildCommand(ref, inputs, planDigest);
  if (requiredCheck !== undefined && (!given || fullDispatch))
    throw new UsageError(
      '--required-check needs an explicitly selected fixture, browser spec or unit test.',
    );
  const command = dryRun
    ? planCommand
    : bindCandidateDispatch({
        runner,
        command: planCommand,
        ref,
        head: git(runner, ['rev-parse', '--verify', 'HEAD']),
        approvalPath,
        decisionPath,
        expectedHead,
        reviewReference,
        requiredCheck,
      });
  // With no input the run is the `checks` job alone: lint and type-check of the changed workspaces.
  const nothingToRun =
    inputs.fixtureComponents.length +
      inputs.fixtureSpecs.length +
      inputs.e2eSpecs.length +
      inputs.unitLanes.length ===
    0;
  const note = fullDispatch
    ? '\n# Dispatching main.yml, the full sharded run, because the plan requires one (rules below).'
    : nothingToRun
      ? '\n# No fixture, spec or unit test file to run: only lint and type-check of the changed workspaces will.'
      : '';
  const fullRun =
    requiresFullRun.length === 0
      ? '\n# requires_full_run: false'
      : `\n# requires_full_run: true\n${requiresFullRun.map(({ path, rule }) => `#   ${path}: ${rule}`).join('\n')}`;
  const text = command.map(shellQuote).join(' ') + note + fullRun;
  if (approvalPath !== undefined) notes.push(`recorded coordinator decision: ${approvalPath}`);
  if (!dryRun && approvalPath === undefined) {
    if (requiredCheck !== undefined) {
      if (git(runner, ['status', '--porcelain']) !== '')
        throw new UsageError('candidate worktree must be clean.');
      (dependencies.preflight ?? candidatePreflight)({
        root: worktree,
        base: git(runner, ['rev-parse', 'origin/main']),
        head: expectedHead ?? '',
        branch: ref,
        repository: loadRepositoryConfig().repository,
        request: createHash('sha256').update(requiredCheck).digest('hex'),
      });
      if (
        git(runner, ['rev-parse', '--verify', 'HEAD']) !== expectedHead ||
        git(runner, ['status', '--porcelain']) !== ''
      )
        throw new UsageError('candidate worktree changed during preflight.');
    }
    const result = runner(command);
    if (result.code !== 0)
      throw new UsageError(`gh workflow run failed: ${result.stderr.trim().split('\n')[0] ?? ''}`);
    // What `gh` prints (the run's URL or id) is the receipt a worker records.
    const printed = `${result.stdout}${result.stderr}`.trim();
    if (printed !== '') notes.push(`dispatched: ${printed.split('\n')[0] ?? ''}`);
    if (requiredCheck !== undefined) notes.push(`required check: ${requiredCheck}`);
  }
  return {
    code: 0,
    output: parsed.flags.has('json')
      ? JSON.stringify({
          ref,
          inputs,
          command,
          requiresFullRun: requiresFullRun.length > 0,
          visualComparisons,
          missingCaptures,
        })
      : text,
    notes,
  };
}

if (import.meta.main) {
  try {
    const argv = Bun.argv.slice(2);
    const parsed = targetedOptions(argv);
    const worktree = resolve(parsed.values['worktree'] ?? process.cwd());
    const { code, output, notes } = runTargeted(parsed, localDependencies(worktree));
    for (const note of notes) process.stderr.write(`targeted-run: ${note}\n`);
    emitResult(argv, { code, output });
    process.exitCode = code;
  } catch (error) {
    // The candidate preflight reads GitHub: a rate limit is a refusal, with its retry time.
    if (!(error instanceof UsageError || error instanceof GitHubRateLimitError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
