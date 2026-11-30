#!/usr/bin/env bun
// Chef leftovers: reports what is still running or holding a resource after a batch, so a
// coordinator can see it in one call instead of stitching together `pgrep`, a process listing and
// `kill -0`.
// It reports three things: processes matching the repository's gate-lock pattern, processes
// whose working directory or open files are inside a worktree, and which listed PIDs are alive.
// It only reports; it never signals, stops or removes anything.
//
// Usage:
//   bun scripts/chef/leftovers.ts [--config <json>] [--worktree <dir> ...] [--pids <n,n>] [--json]
//
// `--config` (default `scripts/chef/repository.json`) supplies `lockPattern`. Worktree lookups read
// every process's working directory, root, executable, open files and mapped files from the kernel
// (`scripts/process-paths.ts`), which takes some seconds on a busy macOS host. When that listing
// cannot be read or trusted, the worktree is left unchecked, and an unchecked worktree is reported
// with the reason and counted as found, never as empty.
//
// Exit codes: 0 nothing found, 1 something found or a worktree could not be checked, 2 invalid CLI
// usage.

import { existsSync, realpathSync } from 'node:fs';
import {
  type ProcessPaths,
  type ProcessPathsReader,
  ProcessPathsUnavailable,
  readProcessPaths,
  usingInside,
} from '../process-paths.ts';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  type Runner,
  UsageError,
} from './process-runner.ts';
import { DEFAULT_CONFIGURATION_PATH, loadRepositoryConfig } from './repository-config.ts';

export { UsageError };

export interface FoundProcess {
  pid: number;
  command: string;
}

export interface WorktreeLeftovers {
  path: string;
  processes: FoundProcess[];
  /** Why the worktree could not be checked; present only then, and it counts as found. */
  error?: string;
}

/** A lookup that could not run, so its absence of results says nothing. */
export class ProbeError extends Error {}

export interface PidStatus {
  pid: number;
  alive: boolean;
}

export interface LeftoversReport {
  lockProcesses: FoundProcess[];
  worktrees: WorktreeLeftovers[];
  pids: PidStatus[];
  found: boolean;
}

export interface LeftoversDependencies {
  runner: Runner;
  isAlive: (pid: number) => boolean;
  /** This process, which is never reported as its own leftover. */
  ownPid: number;
  /** The process listing; injected by unit tests so they never read the real host. */
  readProcessPaths: ProcessPathsReader;
}

/** `kill -0`: a process that exists but belongs to another user is alive (EPERM). */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Parse `pgrep -fl` output: one `<pid> <command line>` per line. */
export function parsePgrep(stdout: string): FoundProcess[] {
  const found: FoundProcess[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match) found.push({ pid: Number(match[1]), command: (match[2] ?? '').trim() });
  }
  return found;
}

/** The caller chain is diagnostic machinery, not leftover work in its own worktree. */
export function callerAncestors(
  pid: number,
  parentOf: (pid: number) => number | undefined,
): Set<number> {
  const ancestors = new Set<number>();
  for (
    let current = parentOf(pid);
    current !== undefined && current > 1 && !ancestors.has(current);
    current = parentOf(current)
  )
    ancestors.add(current);
  return ancestors;
}

function callerAncestorPids(runner: Runner, ownPid: number): Set<number> {
  return callerAncestors(ownPid, (pid) => {
    const result = runner(['ps', '-o', 'ppid=', '-p', String(pid)]);
    const parent = Number(result.stdout.trim());
    return Number.isInteger(parent) ? parent : undefined;
  });
}

/** Processes whose command line matches the extended regular expression `pattern`. */
export function findLockProcesses(
  pattern: string,
  runner: Runner = defaultRunner,
  ownPid = process.pid,
): FoundProcess[] {
  const result = runner(['pgrep', '-fl', pattern]);
  // pgrep exits 1 when nothing matches; any other failure leaves stdout empty too.
  return parsePgrep(result.stdout).filter((item) => item.pid !== ownPid);
}

/**
 * Processes whose working directory, root, executable, open files or mapped files lie inside
 * `directory`, less this process and its callers. Throws `ProbeError` when the process listing
 * cannot be read or trusted, so an unchecked directory is never reported as empty.
 */
export function findWorktreeProcesses(
  directory: string,
  runner: Runner = defaultRunner,
  ownPid = process.pid,
  readPaths: ProcessPathsReader = readProcessPaths,
): FoundProcess[] {
  // The kernel reports resolved paths, so a symlinked directory (macOS /tmp) must be resolved.
  const resolved = existsSync(directory) ? realpathSync(directory) : directory;
  let listing: ProcessPaths[];
  try {
    listing = readPaths({ heldPaths: true });
  } catch (error) {
    if (!(error instanceof ProcessPathsUnavailable)) throw error;
    throw new ProbeError(`could not list the processes using ${resolved}: ${error.message}`);
  }
  const inside = usingInside(resolved, listing);
  if (inside.length === 0) return [];
  const callers = callerAncestorPids(runner, ownPid);
  return inside
    .filter((item) => item.pid !== ownPid && !callers.has(item.pid))
    .map((item) => ({ pid: item.pid, command: item.command }));
}

export interface LeftoversRequest {
  lockPattern?: string | undefined;
  worktrees?: string[] | undefined;
  pids?: number[] | undefined;
}

export function findLeftovers(
  request: LeftoversRequest,
  dependencies: Partial<LeftoversDependencies> = {},
): LeftoversReport {
  const runner = dependencies.runner ?? defaultRunner;
  const isAlive = dependencies.isAlive ?? processIsAlive;
  const ownPid = dependencies.ownPid ?? process.pid;
  const readPaths = dependencies.readProcessPaths ?? readProcessPaths;
  const lockProcesses =
    request.lockPattern === undefined ? [] : findLockProcesses(request.lockPattern, runner, ownPid);
  const worktrees = (request.worktrees ?? []).map((path): WorktreeLeftovers => {
    try {
      return { path, processes: findWorktreeProcesses(path, runner, ownPid, readPaths) };
    } catch (error) {
      if (!(error instanceof ProbeError)) throw error;
      return { path, processes: [], error: error.message };
    }
  });
  const pids = (request.pids ?? []).map((pid) => ({ pid, alive: isAlive(pid) }));
  const found =
    lockProcesses.length > 0 ||
    worktrees.some((item) => item.processes.length > 0 || item.error !== undefined) ||
    pids.some((item) => item.alive);
  return { lockProcesses, worktrees, pids, found };
}

function renderProcess(item: FoundProcess): string {
  const command = item.command.length > 100 ? `${item.command.slice(0, 97)}...` : item.command;
  return `  ${item.pid} ${command}`;
}

export function renderLeftovers(report: LeftoversReport): string {
  if (!report.found && report.pids.length === 0 && report.worktrees.length === 0)
    return 'Nothing found.';
  const lines: string[] = [];
  lines.push(`lock processes: ${report.lockProcesses.length}`);
  for (const item of report.lockProcesses) lines.push(renderProcess(item));
  for (const worktree of report.worktrees) {
    lines.push(
      worktree.error === undefined
        ? `worktree ${worktree.path}: ${worktree.processes.length} process(es)`
        : `worktree ${worktree.path}: could not be checked (${worktree.error})`,
    );
    for (const item of worktree.processes) lines.push(renderProcess(item));
  }
  if (report.pids.length > 0) {
    const alive = report.pids.filter((item) => item.alive).map((item) => item.pid);
    const dead = report.pids.filter((item) => !item.alive).map((item) => item.pid);
    lines.push(`pids alive: ${alive.length === 0 ? 'none' : alive.join(',')}`);
    if (dead.length > 0) lines.push(`pids gone: ${dead.join(',')}`);
  }
  lines.push(report.found ? 'Leftovers found.' : 'Nothing found.');
  return lines.join('\n');
}

export function run(
  argv: string[],
  dependencies: Partial<LeftoversDependencies> = {},
): { code: number; output: string } {
  const parsed = parseOptions(argv, {
    values: ['config', 'pids'],
    repeated: ['worktree'],
    flags: ['json'],
  });
  if (parsed.positionals.length > 0)
    throw new UsageError(`Unexpected argument ${parsed.positionals[0]}.`);
  const config = loadRepositoryConfig(parsed.values['config'] ?? DEFAULT_CONFIGURATION_PATH);
  let pids: number[] = [];
  if (parsed.values['pids'] !== undefined) {
    pids = parsed.values['pids'].split(',').map((item) => Number(item.trim()));
    if (pids.some((pid) => !Number.isInteger(pid) || pid <= 0))
      throw new UsageError('--pids takes a comma-separated list of process ids.');
  }
  const report = findLeftovers(
    { lockPattern: config.lockPattern, worktrees: parsed.repeated['worktree'], pids },
    dependencies,
  );
  return {
    code: report.found ? 1 : 0,
    output: parsed.flags.has('json') ? JSON.stringify(report) : renderLeftovers(report),
  };
}

if (import.meta.main) {
  try {
    const { code, output } = run(Bun.argv.slice(2));
    emitResult(Bun.argv.slice(2), { code, output });
    process.exitCode = code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
