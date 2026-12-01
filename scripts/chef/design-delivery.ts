#!/usr/bin/env bun
// Which design candidates have reached `main` (COR-2911).
//
// A design audit once called four screens matching while citing candidates no one had merged, and
// each had to be recovered and verified against `main` before delivery. A recorded design verdict
// (`design-verdict.ts`) approves a head; only a delivery makes it shipped. This module keeps the
// two apart, in the execution-state directory beside the verdicts:
//   <head>.verdicts       the reviewer's rows (`design-verdict.ts record`); approval reads it, and
//                         `<head>.comparison.json` when one exists
//   <head>.delivered.json written by `apply` only: the `main` revision that delivered the head
//
// Statuses: `ready-for-delivery` (approved, not on `main`: a local candidate counts as ready, never
// as shipped), `shipped` (a delivery receipt was applied), `not-approved` (no passing verdict).
//
// Usage:
//   bun scripts/chef/design-delivery.ts apply --head <sha> --ticket <COR-n> --merge-commit <sha>
//     --integration-tree <sha> --state-directory <dir> [--ref origin/main] [--worktree <path>]
//   bun scripts/chef/design-delivery.ts report --candidates <file> --state-directory <dir> [--json]
// `--candidates` lists `COR-n | <full head sha> | blocker (optional)` per line. `apply` takes the
// receipt of `deliver.ts` (its merge commit) and the integration tree of the delivery request, and
// refuses unless the head is the approved one, the merge commit is reachable from the ref (fetched
// by the caller) and its tree is the tree the delivery pushed: a squash merge keeps the candidate's
// identity through that tree, so a stale head or an unrelated `main` revision fails. `report` lists
// every candidate with its status; a shipped one stays listed beside a ready neighbor and nothing
// in the report holds a receipt. Exit codes: 0 done, 1 refused, 2 invalid usage.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { comparisonRecord, designVerdictPath, failingVerdictRows } from './design-verdict.ts';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  UsageError,
  type RunnerResult,
} from './process-runner.ts';

const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export interface DesignCandidate {
  /** The owning ticket. */
  ticket: string;
  /** The exact verified revision. */
  head: string;
  /** Why it is not delivered, when one is recorded. */
  blocker?: string | undefined;
}

export type DesignDeliveryStatus = 'shipped' | 'ready-for-delivery' | 'not-approved';

export interface DesignDeliveryEntry extends DesignCandidate {
  status: DesignDeliveryStatus;
  /** The `main` revision that delivered the head; present only when shipped. */
  mainRevision?: string;
  /** Why the head is not approved; empty otherwise. */
  problems: string[];
}

/** What `deliver.ts` and its request establish about one delivery. */
export interface DeliveryReceipt {
  head: string;
  mergeCommit: string;
  /** The tree the delivery pushed: the request's integration tree, or the landed tree. */
  tree: string;
}

export type Git = (args: string[]) => Pick<RunnerResult, 'code' | 'stdout' | 'stderr'>;

function deliveredPath(stateDirectory: string, head: string): string {
  return join(dirname(designVerdictPath(stateDirectory, head)), `${head}.delivered.json`);
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** The reasons the recorded design verdicts do not approve `head`; empty when they do. */
export function approvalProblems(stateDirectory: string, head: string): string[] {
  const verdicts = readText(designVerdictPath(stateDirectory, head));
  if (verdicts === undefined) return [`no design verdict is recorded for ${head}`];
  const problems = failingVerdictRows(verdicts).map((row) => `verdict row ${row}`);
  const comparison = readText(
    designVerdictPath(stateDirectory, head).replace(/\.verdicts$/, '.comparison.json'),
  );
  if (comparison !== undefined) {
    try {
      const parsed = comparisonRecord.parse(JSON.parse(comparison));
      if (parsed.head !== head) problems.push('the comparison record is for another head');
      else if (!parsed.pass) problems.push('the screen comparison blocks landing');
    } catch {
      problems.push('the comparison record is unreadable');
    }
  }
  return problems;
}

/** The delivery status of one candidate, read from the execution-state directory. */
export function designDeliveryEntry(
  stateDirectory: string,
  candidate: DesignCandidate,
): DesignDeliveryEntry {
  const problems = approvalProblems(stateDirectory, candidate.head);
  if (problems.length > 0) return { ...candidate, status: 'not-approved', problems };
  const delivered = readText(deliveredPath(stateDirectory, candidate.head));
  if (delivered !== undefined) {
    try {
      const record = JSON.parse(delivered) as { head?: unknown; mainRevision?: unknown };
      if (record.head === candidate.head && typeof record.mainRevision === 'string')
        if (COMMIT.test(record.mainRevision))
          return {
            ...candidate,
            status: 'shipped',
            mainRevision: record.mainRevision,
            problems: [],
          };
    } catch {
      // An unreadable delivery record proves nothing: the candidate is still not shipped.
    }
  }
  return { ...candidate, status: 'ready-for-delivery', problems: [] };
}

/**
 * Applies a delivery receipt to an approved candidate and records the `main` revision, only after
 * checking that the receipt is for this head, that the revision is reachable from `ref`, and that
 * its tree is the one the delivery pushed. Throws a `UsageError` naming the first failed check;
 * nothing is written then.
 */
export function applyDeliveryReceipt(options: {
  stateDirectory: string;
  candidate: DesignCandidate;
  receipt: DeliveryReceipt;
  git: Git;
  ref?: string;
}): DesignDeliveryEntry {
  const { stateDirectory, candidate, receipt, git } = options;
  const ref = options.ref ?? 'origin/main';
  if (
    ![receipt.head, receipt.mergeCommit, receipt.tree, candidate.head].every((v) => COMMIT.test(v))
  )
    throw new UsageError('the receipt and the candidate must name full commit SHAs.');
  const problems = approvalProblems(stateDirectory, candidate.head);
  if (problems.length > 0)
    throw new UsageError(`${candidate.head} is not approved: ${problems.join('; ')}.`);
  if (receipt.head !== candidate.head)
    throw new UsageError(
      `stale candidate: the receipt delivered ${receipt.head}, not the approved ${candidate.head}.`,
    );
  const reachable = git(['merge-base', '--is-ancestor', receipt.mergeCommit, ref]);
  if (reachable.code !== 0)
    throw new UsageError(
      `${receipt.mergeCommit} is not reachable from ${ref} (exit ${reachable.code}); fetch it, or it has not landed.`,
    );
  const tree = git(['rev-parse', `${receipt.mergeCommit}^{tree}`]);
  if (tree.code !== 0 || tree.stdout.trim() !== receipt.tree)
    throw new UsageError(
      `${receipt.mergeCommit} does not correspond to the approved change: its tree is ${tree.stdout.trim() || 'unreadable'}, not the delivered ${receipt.tree}.`,
    );
  const path = deliveredPath(stateDirectory, candidate.head);
  mkdirSync(dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.partial`;
  writeFileSync(
    staging,
    `${JSON.stringify({ head: candidate.head, ticket: candidate.ticket, mainRevision: receipt.mergeCommit, tree: receipt.tree })}\n`,
  );
  renameSync(staging, path);
  return designDeliveryEntry(stateDirectory, candidate);
}

export interface DesignDeliveryReport {
  shipped: DesignDeliveryEntry[];
  /** Approved and not on `main`, in the order given. */
  ready: DesignDeliveryEntry[];
  notApproved: DesignDeliveryEntry[];
}

/** Every candidate's status. A shipped candidate stays listed whatever its neighbors are. */
export function designDeliveryReport(
  stateDirectory: string,
  candidates: readonly DesignCandidate[],
): DesignDeliveryReport {
  const entries = candidates.map((candidate) => designDeliveryEntry(stateDirectory, candidate));
  return {
    shipped: entries.filter((entry) => entry.status === 'shipped'),
    ready: entries.filter((entry) => entry.status === 'ready-for-delivery'),
    notApproved: entries.filter((entry) => entry.status === 'not-approved'),
  };
}

/** The report as lines a coordinator reads. */
export function renderDesignDeliveryReport(report: DesignDeliveryReport): string {
  const lines = [
    `shipped (${report.shipped.length}): verified and on main`,
    ...report.shipped.map(
      (entry) => `  ${entry.ticket}: ${entry.head} delivered as ${entry.mainRevision}`,
    ),
    `ready for delivery (${report.ready.length}): verified, not on main`,
    ...report.ready.map(
      (entry) =>
        `  ${entry.ticket}: ${entry.head}${entry.blocker === undefined ? '' : ` blocked: ${entry.blocker}`}`,
    ),
    `not approved (${report.notApproved.length})`,
    ...report.notApproved.map(
      (entry) => `  ${entry.ticket}: ${entry.head}: ${entry.problems.join('; ')}`,
    ),
  ];
  return lines.join('\n');
}

/** Candidates from `COR-n | <head sha> | blocker` lines. */
export function parseCandidates(text: string): DesignCandidate[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [ticket = '', head = '', ...rest] = line.split('|').map((field) => field.trim());
      const blocker = rest.join('|').trim();
      if (!/^COR-\d+$/.test(ticket) || !COMMIT.test(head))
        throw new UsageError(`expected "COR-n | <full head sha> | blocker", got "${line}"`);
      return { ticket, head, ...(blocker === '' ? {} : { blocker }) };
    });
}

export function run(argv: string[]): { code: number; output: string } {
  const parsed = parseOptions(argv, {
    values: [
      'head',
      'ticket',
      'merge-commit',
      'integration-tree',
      'state-directory',
      'ref',
      'worktree',
      'candidates',
    ],
    flags: ['json'],
  });
  const command = parsed.positionals[0];
  const stateDirectory = parsed.values['state-directory'];
  if (parsed.positionals.length !== 1 || (command !== 'apply' && command !== 'report'))
    throw new UsageError(
      'Usage: design-delivery.ts apply|report --state-directory <dir> ...; see its header.',
    );
  if (stateDirectory === undefined || stateDirectory === '')
    throw new UsageError('--state-directory is required.');
  const state = resolve(stateDirectory);
  if (command === 'report') {
    const file = parsed.values['candidates'];
    if (file === undefined) throw new UsageError('--candidates is required.');
    const report = designDeliveryReport(state, parseCandidates(readFileSync(file, 'utf8')));
    return {
      code: 0,
      output: parsed.flags.has('json')
        ? JSON.stringify(report)
        : renderDesignDeliveryReport(report),
    };
  }
  const require = (name: string): string => {
    const value = parsed.values[name];
    if (value === undefined) throw new UsageError(`--${name} is required.`);
    return value;
  };
  const head = require('head');
  const worktree = parsed.values['worktree'];
  try {
    const entry = applyDeliveryReceipt({
      stateDirectory: state,
      candidate: { ticket: require('ticket'), head },
      receipt: {
        head,
        mergeCommit: require('merge-commit'),
        tree: require('integration-tree'),
      },
      git: (args) =>
        defaultRunner(['git', ...args], worktree === undefined ? undefined : { cwd: worktree }),
      ...(parsed.values['ref'] === undefined ? {} : { ref: parsed.values['ref'] }),
    });
    return { code: 0, output: `shipped: ${entry.ticket} ${entry.head} as ${entry.mainRevision}` };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { code: 1, output: `refused: ${error.message}` };
  }
}

if (import.meta.main) {
  try {
    const result = run(Bun.argv.slice(2));
    emitResult(Bun.argv.slice(2), result);
    process.exitCode = result.code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
