import { describe, expect, test } from 'bun:test';
import type { Runner } from '../chef/process-runner.ts';
import { FakePueue } from './fake-pueue.ts';
import { parseStatus, Pueue, resultExitCode, runResult } from './pueue.ts';

const status = (tasks: Record<string, unknown>) => JSON.stringify({ tasks, groups: {} });
const task = (id: number, value: unknown) => ({
  id,
  label: 'l',
  path: '/p',
  group: 'g',
  status: value,
});

describe('parseStatus', () => {
  test('reads each status shape Pueue prints, and every result variant', () => {
    const tasks = parseStatus(
      status({
        0: task(0, { Done: { result: 'Success' } }),
        1: task(1, { Done: { result: { Failed: 3 } } }),
        2: task(2, { Done: { result: 'Killed' } }),
        3: task(3, { Done: { result: 'FailedToSpawn' } }),
        4: task(4, 'Locked'),
        5: task(5, { Stashed: { enqueue_at: null } }),
        6: task(6, { Running: {} }),
      }),
    );
    expect(tasks.map((item) => [item.state, item.result])).toEqual([
      ['done', { kind: 'success' }],
      ['done', { kind: 'failed', code: 3 }],
      ['done', { kind: 'killed' }],
      ['done', { kind: 'other', detail: 'FailedToSpawn' }],
      ['locked', undefined],
      ['stashed', undefined],
      ['running', undefined],
    ]);
  });

  test('never keeps a task environment, which holds whatever the adding shell held', () => {
    const [only] = parseStatus(status({ 0: { ...task(0, 'Locked'), envs: { API_KEY: 'x' } } }));
    expect(only === undefined ? [] : Object.keys(only)).not.toContain('envs');
  });
});

describe('result', () => {
  test('exits with the task’s own code, unlike pueue wait, and 3 while it runs', () => {
    const daemon = new FakePueue();
    daemon.seed({
      label: 'l',
      path: '/p',
      group: 'g',
      command: 'x',
      status: 'Done',
      result: { Failed: 9 },
    });
    daemon.seed({ label: 'l', path: '/p', group: 'g', command: 'x', status: 'Running' });
    daemon.seed({
      label: 'l',
      path: '/p',
      group: 'g',
      command: 'x',
      status: 'Done',
      result: 'Killed',
    });
    const pueue = new Pueue((command) => daemon.run(command));
    expect(runResult(['result', '0'], pueue).code).toBe(9);
    expect(runResult(['result', '1'], pueue).code).toBe(3);
    expect(runResult(['result', '2'], pueue).code).toBe(1);
    expect(runResult(['result', '7'], pueue).code).toBe(1);
  });

  test('a Failed result of 0 still exits non-zero', () => {
    expect(
      resultExitCode({
        id: 0,
        label: 'l',
        path: '/p',
        group: 'g',
        command: '',
        state: 'done',
        result: { kind: 'failed', code: 0 },
      }),
    ).toBe(1);
  });
});

describe('Pueue', () => {
  test('a pueue that is not installed says how to install it', () => {
    const runner: Runner = () => ({ code: 127, stdout: '', stderr: 'pueue: not found' });
    expect(() => new Pueue(runner).tasks()).toThrow('pueued -d');
  });
});
