#!/usr/bin/env bun
// Chef merge gate: the whole verify, comment, merge and confirm sequence for one pull request, so
// a coordinator merges with one call instead of several, and the merge cannot skip a check the
// hand-run sequence used to forget.
//
// It runs no test gate. A worker runs its focused checks before opening the pull request, and
// GitHub Actions' nightly full suite on `main` is the backstop (AGENTS.md "Gate on local
// checks"); `main`
// moving is not a reason to repeat either. It refuses only for the reasons below, each a fast check.
//
// Usage:
//   bun scripts/chef/merge-gate.ts [--config <json>] --pr <n> --worktree <dir> --comment-file <md>
//                                  --verification-file <json> --verification-digest <sha256>
//                                  [--head <sha>] [--dry-run] [--json] [--fixes-main]
//                                  [--usage-log <file> --transcript <path>...]
//
// The steps run in order and stop at the first failure, which is named:
//   1. fetch          `git fetch origin <default>`, retried up to three times when Git cannot lock the ref;
//   2. head           the pull request is open, and its `headRefOid` equals the worktree's HEAD and,
//                     with `--head`, the head the coordinator pinned at acceptance;
//   3. conflict       GitHub reports the pull request mergeable. `mergeable` `CONFLICTING` or
//                     `mergeStateStatus` `DIRTY` refuses at `conflict`; `UNKNOWN` is read again, up to
//                     five times two seconds apart, and still `UNKNOWN` refuses at `mergeable`. A base
//                     that merely moved (`BEHIND`) is not a refusal;
//   3b. main health   the latest completed `main.yml` run on `<default>` (`main-ci.ts`, read with
//                     `gh run list`) failed, or GitHub cannot say: the report carries a
//                     `mainHealthWarning` (`main health unknown` when unread) and the merge goes
//                     ahead. `--fixes-main` marks the pull request as a declared repair;
//   4. threads        every review thread is resolved, and SEEN equals TOTAL;
//   5. comment        post the comment file (skipped with --dry-run);
//   6. merge          `gh pr merge --<method> --match-head-commit <head>` (skipped with --dry-run);
//   7. confirm        the pull request is MERGED, and the merge commit's tree equals the tree
//                     `git merge-tree --write-tree <mergeCommit>^1 <head>` computes: the head itself
//                     when the merge commit's parent is contained in it, else the clean merge of the
//                     two, after verifying the approved and preflight trees and the actual parent
//                     on main (`treesMatch`). Skipped with --dry-run.
//
// Cross-session merge lock: unless --dry-run, the command line holds one exclusive lock in the Git
// common directory (`corvidae-merge-lock`, a lock of `scripts/directory-lock.ts`) from before
// step 1 to after step 7, so two sessions never merge at once. A waiting merge prints who holds it;
// a lock whose holder died is reclaimed.
//
// It prints { pr, head, base, mergeable, threads, merged, mergeCommit, treesMatch, failedStep },
// plus `mainHealthWarning` when `main` is red or its health is unknown.
//
// Spend record (optional): `--usage-log <file>` with one or more `--transcript <path>` (a
// transcript file, or a directory searched recursively) totals those transcripts' tokens with
// `transcript-usage.ts` after a successful merge and appends one tab-separated line to the file:
// ISO time, pull request number, merge SHA, input, cached input and output tokens (input is what
// was not read from cache). The two flags go together, and a missing transcript is refused before
// anything is posted. Without them nothing changes. If the record cannot be written, the report
// names a `usage` step as failed, with the pull request already merged.
//
// Exit codes: 0 every step passed (under --dry-run: every check passed), 1 a step failed or the
// merged tree differs from the expected tree, 2 invalid CLI usage.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { processStartTime, type HostLockHolder } from '../../packages/process-lease/src/index.ts';
import { acquireDirectoryLock, type AcquireDirectoryLockOptions } from '../directory-lock.ts';
import {
  isDeliveryMergeObservation,
  loadDeliveryVerification,
  recordDeliveryMergeObservation,
  validateDeliveryApproval,
  validateDeliveryCiEvidence,
  validateDeliveryMergeObservation,
  validateDeliveryVerification,
  withDeliveryAuthorityFences,
  type DeliveryVerification,
  type DeliveryVerificationDependencies,
} from './delivery-verification.ts';
import { readExecutionSnapshot } from './execution-state.ts';
import { fetchWithRetry } from './fetch-retry.ts';
import { validateLandingEvidence } from './landing-evidence.ts';
import { mainCiComparisonWarning, mainCiHealth, mainCiWarning } from './main-ci.ts';
import { acceptMovedBase, describeConflicts, mergeHeadOnto } from './moved-base.ts';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  requireOption,
  UsageError,
  type Runner,
} from './process-runner.ts';
import { remoteGit } from './remote-git.ts';
import { DEFAULT_CONFIGURATION_PATH, loadRepositoryConfig } from './repository-config.ts';
import { listThreads, ReviewThreadsError } from './review-threads.ts';
import { totalUsage, type UsageTotals } from './transcript-usage.ts';

export { UsageError };

/** How many times GitHub's `UNKNOWN` mergeability is read before delivery gives up. */
const MERGEABLE_READS = 5;
/** How long to wait between those reads. */
const MERGEABLE_INTERVAL_MS = 2000;

export interface MergeGateOptions {
  configPath: string;
  pr: number;
  worktree: string;
  commentFile: string;
  dryRun: boolean;
  /** The head pinned at acceptance; when given, the pull request's head must equal it. */
  expectedHead?: string | undefined;
  /** Read main's health from the latest `main.yml` run. Library callers opt in; the command line does. */
  checkMainHealth?: boolean | undefined;
  /** Declares this pull request a repair of a red `main`; a warning is still given. */
  fixesMain?: boolean | undefined;
  /** Where the cross-session merge lock lives; defaults to the Git common directory. */
  lockDirectory?: string | undefined;
  /** How often a waiter rechecks the merge lock, in milliseconds. */
  lockPollIntervalMs?: number | undefined;
  /** Where to append the spend record after a successful merge; needs `transcripts`. */
  usageLog?: string | undefined;
  /** Transcript files or directories whose token usage the spend record totals. */
  transcripts?: string[] | undefined;
  verification: DeliveryVerification;
}

export interface MergeGateReport {
  pr: number;
  /** The worktree's HEAD, which is the commit that was merged. */
  head: string | null;
  /** `origin/<default>` as fetched before the merge. */
  base: string | null;
  /** GitHub's `mergeable` value at the last read, or `null` when it was not read. */
  mergeable: string | null;
  threads: { seen: number; total: number; unresolved: number } | null;
  merged: boolean;
  mergeCommit: string | null;
  /** Whether the merge commit's tree equals the expected tree; `null` when it was not checked. */
  treesMatch: boolean | null;
  /** Set when `main`'s latest `main.yml` run failed or could not be read; a warning, never a refusal. */
  mainHealthWarning?: string;
  /**
   * The commits of `origin/<default>` that the head was merged onto after its evidence, oldest
   * first, so the landing comment can name them. Absent when `main` had not moved.
   */
  mergedMainCommits?: string[];
  /** Whether the pull request was declared a repair of a red `main` (`--fixes-main`). */
  fixesMain?: boolean;
  /** The step that failed, or `null` when every step passed. */
  failedStep: string | null;
  /** Why it failed, in one line. */
  detail: string | null;
  /** The tokens appended to the usage log; present only when a spend record was written. */
  usage?: UsageTotals;
}

export interface MergeGateDependencies {
  runner: Runner;
  /** Totals the tokens of the transcripts at these paths; defaults to `transcript-usage.ts`. */
  usage: (paths: string[]) => UsageTotals;
  now: () => Date;
  /** Blocks between fetch retries and mergeability reads; defaults to `Bun.sleepSync`. */
  sleep: (milliseconds: number) => void;
  verification: DeliveryVerificationDependencies;
}

interface PullRequestView {
  headRefOid?: unknown;
  mergeable?: unknown;
  mergeStateStatus?: unknown;
  state?: unknown;
  mergeCommit?: { oid?: unknown } | null;
}

function firstLine(text: string): string {
  return (text.split('\n').find((line) => line.trim() !== '') ?? '').trim().slice(0, 200);
}

/** Verify the provider's squash against both the approved and preflight identities. */
function verifySquash(input: {
  runner: Runner;
  method: 'squash' | 'merge' | 'rebase';
  worktree: string;
  defaultBranch: string;
  head: string;
  mergeCommit: string;
  predicted: { base: string; tree: string };
  attested: { base: string; tree: string };
}): { problem: string } | { base: string; tree: string } {
  const git = remoteGit(input.runner, input.worktree);
  const invalid = {
    problem: 'the provider merge identity or its main history could not be verified',
  };
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(input.mergeCommit)) return invalid;
  const head = git('rev-parse', 'HEAD');
  const status = git('status', '--porcelain');
  if (
    head.code !== 0 ||
    head.stdout.trim() !== input.head ||
    status.code !== 0 ||
    status.stdout.trim() !== ''
  )
    return invalid;
  if (
    git('fetch', 'origin', input.defaultBranch).code !== 0 ||
    git('fetch', 'origin', input.mergeCommit).code !== 0
  )
    return invalid;
  const parents = git('rev-list', '--parents', '-n', '1', input.mergeCommit);
  const parts = parents.stdout.trim().split(/\s+/);
  if (
    parents.code !== 0 ||
    parts.length !== (input.method === 'merge' ? 3 : 2) ||
    (input.method === 'merge' && parts[2] !== input.head) ||
    parts[0] !== input.mergeCommit ||
    !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(parts[1] ?? '')
  )
    return invalid;
  const base = parts[1]!;
  if (
    git('merge-base', '--is-ancestor', input.mergeCommit, `origin/${input.defaultBranch}`).code !==
      0 ||
    git('merge-base', '--is-ancestor', input.predicted.base, base).code !== 0
  )
    return invalid;
  const treeResult = git('rev-parse', `${input.mergeCommit}^{tree}`);
  const tree = treeResult.stdout.trim();
  if (treeResult.code !== 0 || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(tree)) return invalid;
  const predicted = acceptMovedBase({
    runner: input.runner,
    worktree: input.worktree,
    head: input.head,
    base: input.predicted.base,
    tree: input.predicted.tree,
    attested: input.attested,
  });
  if ('problem' in predicted) return predicted;
  if (input.method === 'rebase') {
    const expected = mergeHeadOnto(git, base, input.head);
    if (!('tree' in expected) || expected.tree !== tree || tree !== input.predicted.tree)
      return invalid;
    return { base: input.predicted.base, tree };
  }
  const actual = acceptMovedBase({
    runner: input.runner,
    worktree: input.worktree,
    head: input.head,
    base,
    tree,
    attested: input.predicted,
  });
  if ('problem' in actual) return actual;
  return { base, tree };
}

function viewPullRequest(
  runner: Runner,
  repository: string,
  pr: number,
  fields: string,
): PullRequestView | string {
  const result = runner(['gh', 'pr', 'view', String(pr), '--repo', repository, '--json', fields]);
  if (result.code !== 0)
    return `gh pr view failed (exit ${result.code}): ${firstLine(result.stderr || result.stdout)}`;
  try {
    return JSON.parse(result.stdout) as PullRequestView;
  } catch {
    return 'gh pr view printed output that is not JSON.';
  }
}

function validateMergeInputs(options: MergeGateOptions, partial: Partial<MergeGateDependencies>) {
  const config = loadRepositoryConfig(options.configPath);
  const verification = loadDeliveryVerification(options.verification, partial.verification);
  if (config.repository !== verification.request.repository)
    throw new UsageError('repository differs from the coordinator-approved delivery');
  if (resolve(options.worktree) !== resolve(verification.request.worktree))
    throw new UsageError('worktree differs from the coordinator-approved ownership');
  if (!existsSync(options.worktree)) throw new UsageError(`No such worktree: ${options.worktree}`);
  if (!existsSync(options.commentFile))
    throw new UsageError(`No such comment file: ${options.commentFile}`);
  if (readFileSync(options.commentFile, 'utf8').trim() === '')
    throw new UsageError(`${options.commentFile} is empty.`);
  const transcripts = options.transcripts ?? [];
  if ((options.usageLog === undefined) !== (transcripts.length === 0))
    throw new UsageError('--usage-log and --transcript go together.');
  for (const transcript of transcripts) {
    if (!existsSync(transcript)) throw new UsageError(`No such transcript: ${transcript}`);
  }

  return { config, verification, transcripts };
}

/** Run the steps while the public entrypoint holds both fences. */
async function mergeGateCore(
  options: MergeGateOptions,
  partial: Partial<MergeGateDependencies> = {},
): Promise<MergeGateReport> {
  const runner = partial.runner ?? defaultRunner;
  const sleep = partial.sleep ?? ((milliseconds: number) => Bun.sleepSync(milliseconds));
  const { config, verification, transcripts } = validateMergeInputs(options, partial);
  const { repository, defaultBranch } = config;
  const report: MergeGateReport = {
    pr: options.pr,
    head: null,
    base: null,
    mergeable: null,
    threads: null,
    merged: false,
    mergeCommit: null,
    treesMatch: null,
    failedStep: null,
    detail: null,
  };
  const git = remoteGit(runner, options.worktree);
  const fail = (step: string, detail: string): MergeGateReport => {
    report.failedStep = step;
    report.detail = detail;
    return report;
  };

  // 1. fetch
  const fetched = fetchWithRetry(() => git('fetch', 'origin', defaultBranch), {
    sleep: partial.sleep,
  });
  if (fetched.code !== 0)
    return fail(
      'fetch',
      `git fetch origin ${defaultBranch} failed (exit ${fetched.code}): ${firstLine(fetched.stderr)}`,
    );
  report.base = git('rev-parse', `origin/${defaultBranch}`).stdout.trim() || null;

  // 2. head
  const headResult = git('rev-parse', 'HEAD');
  if (headResult.code !== 0)
    return fail(
      'head',
      `${options.worktree} is not a Git worktree: ${firstLine(headResult.stderr)}`,
    );
  const head = headResult.stdout.trim();
  report.head = head;

  // 2 and 3. head and conflict: one view per read, so a push during the wait is seen
  const fields = 'headRefOid,mergeable,mergeStateStatus,state';
  for (let read = 1; ; read++) {
    const view = viewPullRequest(runner, repository, options.pr, fields);
    if (typeof view === 'string') return fail('head', view);
    if (view.state !== 'OPEN')
      return fail('head', `the pull request is ${String(view.state)}, not OPEN.`);
    const pullRequestHead = typeof view.headRefOid === 'string' ? view.headRefOid : '';
    if (pullRequestHead !== head)
      return fail(
        'head',
        `the worktree is at ${head.slice(0, 12)} but the pull request head is ${pullRequestHead.slice(0, 12) || 'unknown'}.`,
      );
    if (options.expectedHead !== undefined && pullRequestHead !== options.expectedHead)
      return fail(
        'head',
        `the pull request head ${pullRequestHead.slice(0, 12)} is not the head pinned at acceptance, ${options.expectedHead.slice(0, 12)}.`,
      );
    report.mergeable = typeof view.mergeable === 'string' ? view.mergeable : null;
    if (view.mergeable === 'CONFLICTING' || view.mergeStateStatus === 'DIRTY')
      return fail(
        'conflict',
        `GitHub reports the pull request conflicts with origin/${defaultBranch} (mergeable ${String(view.mergeable)}, merge state ${String(view.mergeStateStatus)}); merge it in, resolve the conflict, and return the new head for acceptance.`,
      );
    if (view.mergeable !== 'UNKNOWN') break;
    if (read >= MERGEABLE_READS)
      return fail(
        'mergeable',
        `GitHub still reports the mergeability as UNKNOWN after ${MERGEABLE_READS} reads; run delivery again shortly.`,
      );
    sleep(MERGEABLE_INTERVAL_MS);
  }

  // 3b. main health: a warning in the report, never a refusal
  if (options.checkMainHealth === true) {
    const health = mainCiHealth(runner, repository, defaultBranch);
    const warning = mainCiWarning(health, defaultBranch);
    if (warning !== undefined) {
      report.mainHealthWarning =
        health.red && health.run !== undefined
          ? `${warning}\n${mainCiComparisonWarning(runner, health.run, options.configPath)}`
          : warning;
      if (health.red && options.fixesMain === true) report.fixesMain = true;
    }
  }

  // 4. threads
  let listing;
  try {
    listing = listThreads(repository, options.pr, runner);
  } catch (error) {
    if (!(error instanceof ReviewThreadsError)) throw error;
    return fail('threads', error.message);
  }
  report.threads = { seen: listing.seen, total: listing.total, unresolved: listing.unresolved };
  if (listing.seen !== listing.total)
    return fail('threads', `read ${listing.seen} of ${listing.total} review threads.`);
  if (listing.unresolved > 0)
    return fail('threads', `${listing.unresolved} review thread(s) are unresolved.`);
  const integration = mergeHeadOnto(git, report.base ?? '', head);
  if ('conflicts' in integration)
    return fail(
      'conflict',
      `the pull request conflicts with origin/${defaultBranch}${describeConflicts(integration.conflicts)}; merge it in, resolve the conflict, and return the new head for acceptance.`,
    );
  if ('failure' in integration)
    return fail(
      'conflict',
      `could not derive the current integration tree for verification: ${integration.failure}`,
    );
  const integrationTree = integration.tree;
  // The identity the verification chain attests: the actual base and tree, or, when main moved
  // after the evidence and the head merges into it cleanly (the merge above), the attested ones.
  // A moved base never needs a new evidence run: only a conflict refuses (owner decision,
  // 2026-11-21), and `acceptMovedBase` (`moved-base.ts`) checks the attested base and tree still
  // describe this head.
  let attested = { base: report.base ?? '', tree: integrationTree };
  let landed: { landedBase: string; landedTree: string } | undefined;
  const { request } = verification;
  if (report.base !== null && report.base !== request.base) {
    const moved = acceptMovedBase({
      runner,
      worktree: options.worktree,
      head,
      base: report.base,
      tree: integrationTree,
      attested: { base: request.base, tree: request.integrationTree },
    });
    if ('problem' in moved)
      return fail('verification', `verification request has a stale base: ${moved.problem}`);
    attested = { base: request.base, tree: request.integrationTree };
    landed = { landedBase: report.base, landedTree: integrationTree };
    if (moved.mergedIn.length > 0) report.mergedMainCommits = moved.mergedIn;
  }
  const verificationProblem = validateDeliveryVerification(
    verification,
    {
      repository,
      revision: head,
      base: attested.base,
      integrationTree: attested.tree,
      route: 'pull-request',
      action: 'merge',
    },
    partial.verification,
  );
  if (verificationProblem !== undefined) return fail('verification', verificationProblem);
  const ciEvidenceProblem = await validateDeliveryCiEvidence(verification, partial.verification);
  if (ciEvidenceProblem !== undefined) return fail('verification', ciEvidenceProblem);
  const landingProblem = await validateLandingEvidence(
    verification,
    { route: 'pull-request', defaultBranch, integrationTree, incomingBase: report.base ?? '' },
    {
      runner,
      ...(partial.verification?.ciProvider === undefined
        ? {}
        : { ciProvider: partial.verification.ciProvider }),
    },
  );
  if (landingProblem !== undefined) return fail('verification', landingProblem);

  if (options.dryRun) return report;

  // 5. comment
  {
    const commentDirectory = mkdtempSync(join(tmpdir(), 'merge-gate-comment-'));
    const commentBody = join(commentDirectory, 'comment.md');
    writeFileSync(commentBody, `${readFileSync(options.commentFile, 'utf8').trimEnd()}\n`);
    const commented = runner([
      'gh',
      'pr',
      'comment',
      String(options.pr),
      '--repo',
      repository,
      '--body-file',
      commentBody,
    ]);
    rmSync(dirname(commentBody), { recursive: true, force: true });
    if (commented.code !== 0)
      return fail(
        'comment',
        `gh pr comment failed (exit ${commented.code}): ${firstLine(commented.stderr)}`,
      );
  }

  // 6. merge, pinned to the head
  await recordDeliveryMergeObservation(
    verification,
    {
      route: 'pull-request',
      pullRequest: options.pr,
      reviewedHead: head,
      base: attested.base,
      integrationTree: attested.tree,
      ...landed,
      state: 'pending-provider-outcome',
    },
    'unknown',
    partial.verification,
  );
  const merge = runner([
    'gh',
    'pr',
    'merge',
    String(options.pr),
    '--repo',
    repository,
    `--${config.mergeMethod}`,
    '--match-head-commit',
    head,
  ]);
  if (merge.code !== 0) {
    const mergeFailure = `gh pr merge failed (exit ${merge.code}): ${firstLine(merge.stderr || merge.stdout)}`;
    // A pull request merges at most once, so one still open at the reviewed head after the call
    // was refused: record that, and a relaunch attempts the same request again. Any other reading
    // stays pending for the relaunch to settle.
    const after = viewPullRequest(runner, repository, options.pr, 'headRefOid,state');
    if (typeof after !== 'string' && after.state === 'OPEN' && after.headRefOid === head) {
      await recordDeliveryMergeObservation(
        verification,
        {
          route: 'pull-request',
          pullRequest: options.pr,
          reviewedHead: head,
          base: attested.base,
          integrationTree: attested.tree,
          ...landed,
          state: 'provider-refused',
        },
        'unresolved',
        partial.verification,
      );
      return fail(
        'merge',
        `${mergeFailure}. The pull request is still open at the reviewed head, so nothing was merged; relaunch the delivery.`,
      );
    }
    return fail(
      'merge',
      `${mergeFailure}. Its outcome is unread; relaunch the delivery, which confirms the merge if it happened.`,
    );
  }

  // 7. confirm
  const merged = viewPullRequest(runner, repository, options.pr, 'headRefOid,state,mergeCommit');
  if (typeof merged === 'string') return fail('confirm', merged);
  if (merged.state !== 'MERGED')
    return fail('confirm', `the pull request is ${String(merged.state)} after the merge call.`);
  report.merged = true;
  if (merged.headRefOid !== head)
    return fail('confirm', 'the merged pull request does not report the reviewed head.');
  const mergeCommit = merged.mergeCommit?.oid;
  if (typeof mergeCommit !== 'string' || mergeCommit === '')
    return fail('confirm', 'the pull request is MERGED but reports no merge commit.');
  report.mergeCommit = mergeCommit;
  const checked = verifySquash({
    runner,
    method: config.mergeMethod,
    worktree: options.worktree,
    defaultBranch,
    head,
    mergeCommit,
    predicted: { base: report.base ?? '', tree: integrationTree },
    attested,
  });
  report.treesMatch = !('problem' in checked);
  if ('problem' in checked) return fail('confirm', checked.problem);
  landed =
    checked.base === attested.base && checked.tree === attested.tree
      ? undefined
      : { landedBase: checked.base, landedTree: checked.tree };
  await recordDeliveryMergeObservation(
    verification,
    {
      route: 'pull-request',
      pullRequest: options.pr,
      reviewedHead: head,
      base: attested.base,
      integrationTree: attested.tree,
      ...landed,
      mergeCommit,
      state: 'confirmed-merge',
    },
    'observed',
    partial.verification,
  );

  // 8. usage (optional): the spend record for this merge
  if (options.usageLog !== undefined) {
    try {
      const totals = (partial.usage ?? totalUsage)(transcripts);
      mkdirSync(dirname(options.usageLog), { recursive: true });
      appendFileSync(
        options.usageLog,
        `${[
          (partial.now ?? (() => new Date()))().toISOString(),
          options.pr,
          mergeCommit,
          totals.input,
          totals.cachedInput,
          totals.output,
        ].join('\t')}\n`,
      );
      report.usage = totals;
    } catch (error) {
      return fail(
        'usage',
        `merged, but the spend record was not written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return report;
}

async function recoverPullRequestMerge(
  options: MergeGateOptions,
  partial: Partial<MergeGateDependencies>,
  verification: ReturnType<typeof loadDeliveryVerification>,
): Promise<MergeGateReport | undefined> {
  const operation = readExecutionSnapshot(verification.state).operations[
    verification.request.operationId
  ];
  if (operation === undefined || operation.outcome === 'intent') return undefined;
  const approval = validateDeliveryApproval(
    verification,
    { route: 'pull-request', action: 'merge' },
    partial.verification,
  );
  const unresolved = (
    detail = approval ??
      'the original pull-request merge remains unconfirmed; it will not be attempted again.',
  ): MergeGateReport => ({
    pr: options.pr,
    head: null,
    base: null,
    mergeable: null,
    threads: null,
    merged: false,
    mergeCommit: null,
    treesMatch: null,
    failedStep: 'recovery',
    detail,
  });
  if (
    approval !== undefined ||
    !isDeliveryMergeObservation(operation.observed) ||
    operation.observed.route !== 'pull-request' ||
    operation.observed.pullRequest !== options.pr
  )
    return unresolved();
  const receipt = operation.observed;
  try {
    validateDeliveryMergeObservation(receipt, verification.request);
  } catch {
    return unresolved();
  }
  const runner = partial.runner ?? defaultRunner;
  const config = loadRepositoryConfig(options.configPath);
  const view = viewPullRequest(
    runner,
    config.repository,
    options.pr,
    'headRefOid,state,mergeCommit',
  );
  if (typeof view === 'string')
    return unresolved(
      `could not read pull request #${options.pr} to settle the original merge (${view}); nothing changed, run the delivery again.`,
    );
  // Still open at the reviewed head: the original merge never happened. Record the refusal on the
  // same operation and let the core attempt the same request afresh, with all of its checks.
  if (
    view.state === 'OPEN' &&
    view.headRefOid === receipt.reviewedHead &&
    operation.outcome !== 'observed' &&
    receipt.state !== 'confirmed-merge'
  ) {
    if (receipt.state === 'pending-provider-outcome')
      await recordDeliveryMergeObservation(
        verification,
        { ...receipt, state: 'provider-refused' },
        'unresolved',
        partial.verification,
      );
    return undefined;
  }
  if (
    view.state !== 'MERGED' ||
    view.headRefOid !== receipt.reviewedHead ||
    typeof view.mergeCommit?.oid !== 'string' ||
    (receipt.mergeCommit !== undefined && receipt.mergeCommit !== view.mergeCommit.oid)
  )
    return unresolved();
  const mergeCommit = view.mergeCommit.oid;
  if ((receipt.landedBase === undefined) !== (receipt.landedTree === undefined))
    return unresolved();
  const checked = verifySquash({
    runner,
    method: config.mergeMethod,
    worktree: options.worktree,
    defaultBranch: config.defaultBranch,
    head: receipt.reviewedHead,
    mergeCommit,
    predicted: {
      base: receipt.landedBase ?? receipt.base,
      tree: receipt.landedTree ?? receipt.integrationTree,
    },
    attested: { base: receipt.base, tree: receipt.integrationTree },
  });
  if ('problem' in checked) return unresolved(checked.problem);
  if (
    receipt.state === 'confirmed-merge' &&
    (checked.base !== (receipt.landedBase ?? receipt.base) ||
      checked.tree !== (receipt.landedTree ?? receipt.integrationTree))
  )
    return unresolved();
  if (receipt.state !== 'confirmed-merge')
    await recordDeliveryMergeObservation(
      verification,
      {
        ...receipt,
        ...(checked.base === receipt.base && checked.tree === receipt.integrationTree
          ? {}
          : { landedBase: checked.base, landedTree: checked.tree }),
        mergeCommit,
        state: 'confirmed-merge',
      },
      'observed',
      partial.verification,
    );
  const report: MergeGateReport = {
    pr: options.pr,
    head: receipt.reviewedHead,
    base: receipt.base,
    mergeable: null,
    threads: null,
    merged: true,
    mergeCommit,
    treesMatch: true,
    failedStep: null,
    detail: null,
  };
  if (options.usageLog !== undefined) {
    const existing = existsSync(options.usageLog) ? readFileSync(options.usageLog, 'utf8') : '';
    if (!existing.split('\n').some((line) => line.split('\t')[2] === mergeCommit)) {
      const totals = (partial.usage ?? totalUsage)(options.transcripts ?? []);
      mkdirSync(dirname(options.usageLog), { recursive: true });
      appendFileSync(
        options.usageLog,
        `${[
          (partial.now ?? (() => new Date()))().toISOString(),
          options.pr,
          mergeCommit,
          totals.input,
          totals.cachedInput,
          totals.output,
        ].join('\t')}\n`,
      );
      report.usage = totals;
    }
  }
  return report;
}

/**
 * Run `action` holding the cross-session merge lock: one exclusive lock in the Git common
 * directory (`corvidae-merge-lock`), so two sessions never merge at once, whether through a pull
 * request or straight into the default branch. The lock is released whatever the outcome, and a
 * dead holder's lock is reclaimed by `scripts/directory-lock.ts`.
 */
export async function withMergeLock<T>(
  options: {
    worktree: string;
    /** What the holder reports to a waiter, for example `merge-gate pr #12`. */
    command: string;
    lockDirectory?: string | undefined;
    lockPollIntervalMs?: number | undefined;
  },
  action: () => T | Promise<T>,
  runner: Runner = defaultRunner,
  onWait?: AcquireDirectoryLockOptions['onWait'],
): Promise<T> {
  let lockDirectory = options.lockDirectory;
  if (lockDirectory === undefined) {
    const common = runner(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: options.worktree,
    });
    if (common.code !== 0 || common.stdout.trim() === '')
      throw new UsageError(
        `${options.worktree} is not a Git worktree: ${firstLine(common.stderr)}`,
      );
    lockDirectory = join(common.stdout.trim(), 'corvidae-merge-lock');
  }
  const holder: HostLockHolder = {
    pid: process.pid,
    ...(processStartTime(process.pid) === undefined
      ? {}
      : { pidStartedAt: processStartTime(process.pid) as string }),
    command: options.command,
    cwd: options.worktree,
    acquiredAt: new Date().toISOString(),
  };
  const held = await acquireDirectoryLock({
    lockDirectory,
    holder,
    ...(options.lockPollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: options.lockPollIntervalMs }),
    ...(onWait === undefined ? {} : { onWait }),
  });
  try {
    return await action();
  } finally {
    await held.release();
  }
}

/** Public consequential route: merge then provider authority fences surround the core transition. */
export async function mergeGate(
  options: MergeGateOptions,
  partial: Partial<MergeGateDependencies> = {},
  onWait?: AcquireDirectoryLockOptions['onWait'],
): Promise<MergeGateReport> {
  const snapshot = structuredClone(options);
  const { verification: loaded } = validateMergeInputs(snapshot, partial);
  if (snapshot.dryRun) return mergeGateCore(snapshot, partial);
  return withMergeLock(
    {
      worktree: snapshot.worktree,
      command: `merge-gate pr #${snapshot.pr}`,
      lockDirectory: snapshot.lockDirectory,
      lockPollIntervalMs: snapshot.lockPollIntervalMs,
    },
    () =>
      withDeliveryAuthorityFences(
        partial.verification?.state ?? loaded.state,
        loaded.request,
        async () =>
          (await recoverPullRequestMerge(snapshot, partial, loaded)) ??
          mergeGateCore(snapshot, partial),
      ),
    partial.runner ?? defaultRunner,
    onWait,
  );
}

export function renderMergeGate(report: MergeGateReport, dryRun: boolean): string {
  const lines = [
    `pr #${report.pr} head=${report.head?.slice(0, 12) ?? 'unknown'} base=${report.base?.slice(0, 12) ?? 'unknown'} mergeable=${report.mergeable ?? 'not checked'}`,
    `threads: ${report.threads === null ? 'not checked' : `seen ${report.threads.seen} of ${report.threads.total}, ${report.threads.unresolved} unresolved`}`,
  ];
  if (report.mainHealthWarning !== undefined)
    lines.push(
      `WARNING main health: ${report.mainHealthWarning}${report.fixesMain === true ? ' Merged as the declared fix.' : ''}`,
    );
  if (report.mergedMainCommits !== undefined)
    lines.push(
      `base moved, landed without a new run: merged onto main commits ${report.mergedMainCommits.map((sha) => sha.slice(0, 12)).join(', ')}`,
    );
  if (report.failedStep !== null) {
    lines.push(`FAILED at ${report.failedStep}: ${report.detail ?? ''}`);
    if (report.merged)
      lines.push(
        `merged=true mergeCommit=${report.mergeCommit?.slice(0, 12) ?? 'unknown'} treesMatch=${report.treesMatch ?? 'unchecked'}`,
      );
  } else if (dryRun) {
    lines.push('Dry run: every check passed; nothing was posted or merged.');
  } else {
    lines.push(
      `merged=true mergeCommit=${report.mergeCommit?.slice(0, 12) ?? 'unknown'} treesMatch=${report.treesMatch ?? 'unchecked'}`,
    );
    if (report.usage !== undefined)
      lines.push(
        `usage recorded: input=${report.usage.input} cachedInput=${report.usage.cachedInput} output=${report.usage.output}`,
      );
  }
  return lines.join('\n');
}

function parseArguments(argv: string[]): { options: MergeGateOptions; json: boolean } {
  const parsed = parseOptions(argv, {
    values: [
      'config',
      'pr',
      'worktree',
      'comment-file',
      'usage-log',
      'head',
      'verification-file',
      'verification-digest',
    ],
    repeated: ['transcript'],
    flags: ['dry-run', 'json', 'fixes-main'],
  });
  if (parsed.positionals.length > 0)
    throw new UsageError(`Unexpected argument ${parsed.positionals[0]}.`);
  const pr = requireOption(parsed, 'pr');
  if (!/^[1-9]\d*$/.test(pr)) throw new UsageError(`"${pr}" is not a pull request number.`);
  const expectedHead = parsed.values['head'];
  if (expectedHead !== undefined && !/^[0-9a-f]{40}$/.test(expectedHead))
    throw new UsageError(`--head "${expectedHead}" is not a full commit SHA.`);
  return {
    json: parsed.flags.has('json'),
    options: {
      configPath: parsed.values['config'] ?? DEFAULT_CONFIGURATION_PATH,
      pr: Number(pr),
      worktree: requireOption(parsed, 'worktree'),
      commentFile: requireOption(parsed, 'comment-file'),
      dryRun: parsed.flags.has('dry-run'),
      checkMainHealth: true,
      fixesMain: parsed.flags.has('fixes-main'),
      expectedHead,
      usageLog: parsed.values['usage-log'],
      transcripts: parsed.repeated['transcript'] ?? [],
      verification: {
        file: requireOption(parsed, 'verification-file'),
        digest: requireOption(parsed, 'verification-digest'),
      },
    },
  };
}

function finish(
  report: MergeGateReport,
  options: MergeGateOptions,
  json: boolean,
): { code: number; output: string } {
  return {
    code: report.failedStep === null ? 0 : 1,
    output: json ? JSON.stringify(report) : renderMergeGate(report, options.dryRun),
  };
}

/** Parses arguments and invokes the same protected route used by the command line. */
export async function run(
  argv: string[],
  dependencies: Partial<MergeGateDependencies> = {},
): Promise<{ code: number; output: string }> {
  const { options, json } = parseArguments(argv);
  const report = await mergeGate(options, dependencies);
  return finish(report, options, json);
}

if (import.meta.main) {
  try {
    const { code, output } = await run(Bun.argv.slice(2));
    emitResult(Bun.argv.slice(2), { code, output });
    process.exitCode = code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
