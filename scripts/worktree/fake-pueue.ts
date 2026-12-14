/**
 * A stateful stand-in for the Pueue daemon, for the worktree scripts' tests. It answers the
 * commands `Pueue` sends (`status --json`, `group add`, `parallel`, `add`, `kill`, `remove`, `log`)
 * from an in-memory task list, records every command, and lets a test decide how a task reacts to
 * a signal, so the ownership and cleanup rules can be exercised without a daemon.
 *
 * @module fake-pueue
 */

import type { RunnerResult } from '../chef/process-runner.ts';

export interface FakeTask {
  id: number;
  label: string;
  path: string;
  group: string;
  command: string;
  status: 'Queued' | 'Running' | 'Paused' | 'Stashed' | 'Done';
  result?: unknown;
  /** The environment `add` ran with, as the `env -u` prefix left it. */
  unset: string[];
}

export class FakePueue {
  tasks: FakeTask[] = [];
  groups: Record<string, number> = { default: 1 };
  commands: string[][] = [];
  /** Whether the daemon answers at all. */
  available = true;
  /** How a running task reacts to `kill --signal`: end, or keep running. */
  onSignal: (task: FakeTask, signal: string) => 'end' | 'ignore' = () => 'end';
  private nextId = 0;

  seed(task: Omit<FakeTask, 'id' | 'unset'> & { id?: number }): FakeTask {
    const created: FakeTask = { ...task, id: task.id ?? this.nextId, unset: [] };
    this.nextId = Math.max(this.nextId, created.id + 1);
    this.tasks.push(created);
    return created;
  }

  /** Answer one `pueue …` command line, possibly behind `env -u NAME …`. */
  run(command: readonly string[]): RunnerResult {
    const unset: string[] = [];
    let index = 0;
    if (command[0] === 'env') {
      index = 1;
      while (command[index] === '-u') {
        unset.push(command[index + 1] ?? '');
        index += 2;
      }
    }
    const args = command.slice(index + 1);
    this.commands.push([...args]);
    if (!this.available) return { code: 1, stdout: '', stderr: 'Failed to connect to the daemon' };
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    switch (args[0]) {
      case 'status':
        return ok(this.statusJson());
      case 'group':
        this.groups[args[2] ?? ''] = 1;
        return ok();
      case 'parallel':
        this.groups[args[2] ?? ''] = Number(args[3]);
        return ok();
      case 'add': {
        const value = (flag: string) => args[args.indexOf(flag) + 1] ?? '';
        const task = this.seed({
          label: value('--label'),
          path: value('--working-directory'),
          group: value('--group'),
          command: args[args.indexOf('--') + 1] ?? '',
          status: 'Running',
        });
        task.unset = unset;
        return ok(`${task.id}\n`);
      }
      case 'kill': {
        const signal = args[1] === '--signal' ? args[2] : undefined;
        const id = Number(args.at(-1));
        const task = this.tasks.find((item) => item.id === id);
        if (task === undefined) return { code: 1, stdout: '', stderr: `no task ${id}` };
        if (signal === undefined || this.onSignal(task, signal) === 'end') {
          task.status = 'Done';
          task.result = signal === undefined ? 'Killed' : { Failed: 143 };
        }
        return ok();
      }
      case 'remove':
        this.tasks = this.tasks.filter((item) => item.id !== Number(args[1]));
        return ok();
      case 'log':
        return ok(`log of ${args[1]}\n`);
      default:
        return { code: 2, stdout: '', stderr: `unknown command ${args[0]}` };
    }
  }

  private statusJson(): string {
    const tasks: Record<string, unknown> = {};
    for (const task of this.tasks) {
      tasks[String(task.id)] = {
        id: task.id,
        label: task.label,
        path: task.path,
        group: task.group,
        command: task.command,
        envs: { SHOULD_NOT_BE_READ: 'x' },
        status:
          task.status === 'Done'
            ? { Done: { result: task.result ?? 'Success' } }
            : { [task.status]: {} },
      };
    }
    const groups = Object.fromEntries(
      Object.entries(this.groups).map(([name, parallel]) => [
        name,
        { status: 'Running', parallel_tasks: parallel },
      ]),
    );
    return JSON.stringify({ tasks, groups });
  }
}
