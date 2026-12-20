import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { outcomeOf, rethrow } from './module-scope-scenario.test-support.ts';

const root = resolve(import.meta.dirname, '..');
const partitionPlan = await outcomeOf(async () => {
  const workflow = Bun.YAML.parse(
    readFileSync(resolve(root, '.github/workflows/main.yml'), 'utf8'),
  ) as {
    jobs: {
      workspaces: {
        strategy: { matrix: { include: { name: string; tasks: string; filters: string }[] } };
        steps: { run?: string }[];
      };
    };
  };
  const job = workflow.jobs.workspaces;
  expect(
    job.steps.some(
      ({ run }) => run?.includes('${{ matrix.tasks }}') && run.includes('${{ matrix.filters }}'),
    ),
  ).toBe(true);
  const dryPlan = async (args: string[]) => {
    const result = await runWithHangGuard(['bunx', 'turbo', 'run', ...args, '--dry=json'], {
      cwd: root,
      env: { ...process.env, TURBO_TOKEN: '', TURBO_TEAM: '' },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const plan = JSON.parse(result.stdout.toString()) as {
      tasks: {
        taskId: string;
        hash: string;
        command: string;
        dependencies: string[];
        outputs: string[] | null;
      }[];
    };
    const examples = plan.tasks.find(({ taskId }) => taskId === '@lostgradient/examples#typecheck');
    if (examples !== undefined) {
      expect(examples.dependencies).toContain('@lostgradient/examples#fixtures:compile');
      const producer = plan.tasks.find(
        ({ taskId }) => taskId === '@lostgradient/examples#fixtures:compile',
      );
      expect(producer?.outputs).toContain('browser/.playwright/**');
    }
    return new Map(
      plan.tasks
        .filter(({ command }) => command !== '<NONEXISTENT>')
        .map(({ taskId, hash }) => [taskId, hash]),
    );
  };
  const full = await dryPlan(['lint', 'typecheck']);
  const combined = new Map<string, string>();
  const owners = new Map<string, string[]>();
  for (const lane of job.strategy.matrix.include) {
    const plan = await dryPlan([...lane.tasks.split(' '), ...lane.filters.split(' ')]);
    for (const [task, hash] of plan) {
      const expected = full.get(task);
      if (expected === undefined) throw new Error(`${lane.name} adds unplanned task ${task}`);
      expect(hash, `${lane.name}: ${task}`).toBe(expected);
      combined.set(task, hash);
      owners.set(task, [...(owners.get(task) ?? []), lane.name]);
    }
  }
  expect([...combined.keys()].toSorted()).toEqual([...full.keys()].toSorted());
  const examples = job.strategy.matrix.include.find(({ name }) => name === 'examples');
  const interborough = job.strategy.matrix.include.find(({ name }) => name === 'interborough');
  expect(examples?.filters).toBe('--filter=@lostgradient/examples');
  expect(interborough?.filters).toBe('--filter=@lostgradient/interborough');
  for (const task of ['lint', 'typecheck']) {
    expect(owners.get(`@lostgradient/examples#${task}`)).toEqual(['examples']);
    expect(owners.get(`@lostgradient/interborough#${task}`)).toEqual(['interborough']);
  }
});

test('hosted compiler partitions preserve the full task graph and hashes', () =>
  rethrow(partitionPlan));
