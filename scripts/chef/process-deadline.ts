#!/usr/bin/env bun
// Chef process deadline: the supervisor `defaultRunner` puts around a command that has a deadline
// (COR-2929). `Bun.spawnSync` ends only the direct child at its timeout, so a grandchild kept
// running and a child that ignored SIGTERM held the caller for as long as it liked. The supervisor
// starts the command in its own process group, and at the deadline it signals the whole group:
// SIGTERM, a short wait for the group to leave, then SIGKILL, and it exits at the deadline plus the
// grace whatever the command did.
//
// Usage: bun process-deadline.ts <deadline ms> <grace ms> <marker> -- <command> [args...]
// The command shares the supervisor's standard streams. Its exit status is the supervisor's; a
// command ended by a signal is `128 + signal` with the signal named on standard error. A command
// ended at the deadline makes the supervisor print `<marker>` on standard error and exit 143, which
// is how the runner tells a deadline from a command's own exit code.

import { constants as osConstants } from 'node:os';

const POLL_MILLISECONDS = 25;
const KILL_SETTLE_MILLISECONDS = 500;

const [deadlineText, graceText, marker, separator, ...command] = process.argv.slice(2);
if (
  separator !== '--' ||
  command.length === 0 ||
  marker === undefined ||
  !(Number(deadlineText) > 0) ||
  !(Number(graceText) >= 0)
) {
  process.stderr.write(
    'usage: process-deadline.ts <deadline ms> <grace ms> <marker> -- <command>\n',
  );
  process.exit(2);
}
const deadlineMilliseconds = Number(deadlineText);
const graceMilliseconds = Number(graceText);

/** Signals every process of group `group`; a group that is already gone is not an error. */
function signalGroup(group: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-group, signal);
    return true;
  } catch {
    return false;
  }
}

let child: ReturnType<typeof Bun.spawn>;
try {
  child = Bun.spawn(command, {
    detached: true,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
} catch (error) {
  const code = (error as { code?: unknown }).code;
  process.stderr.write(
    `could not start the command (${error instanceof Error ? error.name : 'Error'}${typeof code === 'string' ? ` ${code}` : ''})\n`,
  );
  process.exit(127);
}

const group = child.pid;
let endedAtDeadline = false;
const timer = setTimeout(() => {
  endedAtDeadline = true;
  void (async () => {
    signalGroup(group, 'SIGTERM');
    const until = Date.now() + graceMilliseconds;
    while (Date.now() < until && signalGroup(group, 0)) await Bun.sleep(POLL_MILLISECONDS);
    signalGroup(group, 'SIGKILL');
    // SIGKILL is delivered at once but the processes leave a moment later: wait, briefly, until the
    // group is gone so the caller never sees a process that is still being torn down.
    const gone = Date.now() + KILL_SETTLE_MILLISECONDS;
    while (Date.now() < gone && signalGroup(group, 0)) await Bun.sleep(POLL_MILLISECONDS);
    process.stderr.write(`${marker}\n`);
    process.exit(143);
  })();
}, deadlineMilliseconds);

const status = await child.exited;
clearTimeout(timer);
if (endedAtDeadline) await new Promise(() => undefined);
if (child.signalCode !== null) {
  const signal = child.signalCode;
  process.stderr.write(`terminated by signal ${signal}\n`);
  process.exit(128 + ((osConstants.signals as Record<string, number | undefined>)[signal] ?? 0));
}
process.exit(status);
