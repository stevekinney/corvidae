/**
 * A snapshot of the host's processes and the helpers that read one: the table `ps` prints and the
 * ancestors of a process. The test watchdog (`scripts/test-watchdog.ts`), the orphan audit
 * (`scripts/agent-process-audit.ts`) and the worktree cleanup read these.
 */

import { processTableEnvironment } from '../packages/process-lease/src/index.ts';
import { parseProcessorTime } from './test-watchdog.ts';

export type ProcessEntry = {
  readonly processGroup: number;
  readonly startedAt: string;
  /** The parent's pid. */
  readonly parent?: number;
  /** The command line. */
  readonly command?: string;
  /** Resident memory, which leaves out compressed and swapped pages. */
  readonly residentBytes?: number;
  /** Processor time used so far. */
  readonly cpuMilliseconds?: number;
};

/** A snapshot of the host's processes by pid. */
export type ProcessTable = ReadonlyMap<number, ProcessEntry>;

/** `lstart` under the C locale, kept byte for byte as `processStartTime` prints it. */
const processLine =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*(.*?)\s*$/;

/**
 * One `ps` snapshot of every process, with the same `lstart` text `processStartTime` records.
 * Undefined when `ps` fails or the snapshot lacks this process: a process must never be judged
 * dead from a table that cannot be trusted.
 */
export function readProcessTable(): ProcessTable | undefined {
  const result = Bun.spawnSync(
    ['ps', '-A', '-ww', '-o', 'pid=,ppid=,pgid=,rss=,time=,lstart=,command='],
    {
      env: processTableEnvironment(),
      stdout: 'pipe',
      stderr: 'ignore',
    },
  );
  if (result.exitCode !== 0) return undefined;
  const table = new Map<number, ProcessEntry>();
  for (const line of result.stdout.toString().split('\n')) {
    const match = processLine.exec(line);
    if (match?.[6] !== undefined) {
      const cpuMilliseconds = parseProcessorTime(match[5] ?? '');
      table.set(Number(match[1]), {
        parent: Number(match[2]),
        processGroup: Number(match[3]),
        residentBytes: Number(match[4]) * 1024,
        ...(cpuMilliseconds === undefined ? {} : { cpuMilliseconds }),
        startedAt: match[6],
        command: match[7] ?? '',
      });
    }
  }
  return table.has(process.pid) ? table : undefined;
}

/** The ancestors of `pid`, nearest first, up to but not including pid 1, which never exits. */
export function ancestorsOf(pid: number, parents: ReadonlyMap<number, number>): number[] {
  const ancestors: number[] = [];
  const seen = new Set([pid]);
  for (let parent = parents.get(pid); parent !== undefined && parent > 1;) {
    if (seen.has(parent)) break;
    seen.add(parent);
    ancestors.push(parent);
    parent = parents.get(parent);
  }
  return ancestors;
}
