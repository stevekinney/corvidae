import { describe, expect, test } from 'bun:test';

import { sweepRendersComponent } from '../../components/examples/browser/fixture-support/src/screenshot-sweep-scope.ts';
import { preparedSlugs, run, UsageError, type EvidencePlanDependencies } from './evidence-plan.ts';
import type { Runner } from './process-runner.ts';
import { comparedFixtureSlugs } from './verification-plan.ts';

function fake(
  changed: string[],
  code = 0,
): { dependencies: EvidencePlanDependencies; calls: string[][] } {
  const calls: string[][] = [];
  const runner: Runner = (command) => {
    calls.push(command);
    const stdout =
      command[1] === 'merge-base'
        ? 'merge-base\n'
        : command.includes('--name-status')
          ? ''
          : command.includes('-z')
            ? `${changed.join('\0')}\0`
            : `${changed.join('\n')}\n`;
    return { code, stdout, stderr: code === 0 ? '' : 'bad revision' };
  };
  return {
    dependencies: {
      runner,
      knownSlugs: () => new Set(['card']),
      previousSlugs: () => new Set(['card']),
      context: (knownSlugs) => ({
        knownSlugs,
        paths: new Set(),
        read: () => undefined,
        selectUnitTests: () => [],
      }),
      readLines: () => ['packages/operative/src/durable/types.ts'],
    },
    calls,
  };
}

describe('evidence-plan', () => {
  test('plans fixtures for deleted component paths without executing the deleted test', () => {
    const { dependencies } = fake([]);
    dependencies.runner = (command) => ({
      code: 0,
      stdout:
        command[1] === 'merge-base'
          ? 'merge-base\n'
          : command.includes('--name-status') || command.includes('--diff-filter=d')
            ? ''
            : 'components/examples/src/components/card/card.test.ts\0',
      stderr: '',
    });
    dependencies.context = (knownSlugs) => ({
      knownSlugs,
      paths: new Set(),
      read: () => undefined,
      selectUnitTests: () => [],
    });
    const plan = JSON.parse(run(['--json'], dependencies).output);
    expect(plan.fixture_slugs).toEqual(['card']);
    expect(plan.unit_tests).toEqual([]);
  });

  test('uses the merge-base visual diff and both fixture inventories while preserving runnable coverage', () => {
    const component = (name: string) =>
      `components/examples/src/components/${name}/${name}.test.ts`;
    const deleted = component('old-card');
    const surviving = component('new-card');
    const oldMove = component('moved-from');
    const newMove = component('moved-to');
    const specs = Array.from(
      { length: 8 },
      (_, index) => `components/examples/browser/tests/new-card-${index}.playwright.ts`,
    );
    const { dependencies } = fake([surviving, newMove]);
    dependencies.knownSlugs = () => new Set(['new-card', 'moved-to']);
    dependencies.previousSlugs = (base) => {
      expect(base).toBe('actual-base');
      return new Set(['old-card', 'moved-from']);
    };
    dependencies.runner = (command) => ({
      code: 0,
      stderr: '',
      stdout:
        command[1] === 'merge-base'
          ? 'actual-base\n'
          : command.includes('--name-status')
            ? `R100\0${oldMove}\0${newMove}\0`
            : command.includes('--diff-filter=d')
              ? `${surviving}\n${newMove}\n`
              : [deleted, surviving, oldMove, newMove].join('\0') + '\0',
    });
    dependencies.context = (knownSlugs) => ({
      knownSlugs,
      paths: new Set([surviving, newMove, ...specs]),
      read: () => '',
      selectUnitTests: () => [{ directory: '', mode: 'partial', tests: [surviving] }],
    });
    const plan = JSON.parse(run(['--json', '--base', 'other-base'], dependencies).output);
    expect(plan.changed).toEqual([surviving, newMove]);
    expect(plan.fixture_slugs).toEqual(['new-card', 'old-card']);
    expect(plan.unit_tests[0].paths).toEqual([surviving]);
    expect(plan.fixture_specs).toEqual(specs);
  });

  test('the visual projection covers deleted component cases and excludes unswept fixtures', () => {
    const path = (name: string) => `components/examples/src/components/${name}/${name}.test.ts`;
    const names = ['approval-card', 'click-away-listener', 'command-palette', 'json-diff-viewer'];
    const changed = names.map(path);
    const surviving = changed.filter((file) => file !== path('click-away-listener'));
    const { dependencies } = fake(surviving);
    const known = new Set([...names, 'terminal']);
    dependencies.knownSlugs = () => known;
    dependencies.previousSlugs = () => known;
    dependencies.runner = (command) => ({
      code: 0,
      stderr: '',
      stdout:
        command[1] === 'merge-base'
          ? 'actual-base\n'
          : command.includes('--name-status')
            ? ''
            : command.includes('--diff-filter=d')
              ? surviving.join('\n') + '\n'
              : [...changed, 'components/terminal/browser/fixtures/terminal.svelte'].join('\0') +
                '\0',
    });
    const plan = JSON.parse(run(['--json'], dependencies).output);
    expect(plan.fixture_slugs).toEqual([...names, 'terminal']);
    expect(plan.fixture_slugs.filter(sweepRendersComponent)).toEqual(names);
    expect(
      comparedFixtureSlugs(
        [...changed, 'components/terminal/browser/fixtures/terminal.svelte'],
        known,
        true,
      ),
    ).toEqual(names);
  });

  test('does not read base fixtures for an unrelated diff', () => {
    const { dependencies } = fake(['packages/example/src/index.ts']);
    dependencies.previousSlugs = () => {
      throw new Error('unexpected fixture inventory');
    };
    expect(JSON.parse(run(['--json'], dependencies).output).fixture_slugs).toEqual([]);
  });
  test('prepares the manifest and reports the actionable failure', () => {
    const calls: string[][] = [];
    const runner: Runner = (command) => {
      calls.push(command);
      return { code: 0, stdout: '', stderr: '' };
    };
    expect(preparedSlugs(runner, () => new Set(['button']))).toEqual(new Set(['button']));
    expect(calls).toEqual([
      ['bun', 'components/examples/browser/fixture-support/scripts/prepare-manifest.ts'],
    ]);
    const failed: Runner = () => ({
      code: 1,
      stdout: '',
      stderr: '253 | context\nerror: missing metadata',
    });
    expect(() => preparedSlugs(failed, () => new Set())).toThrow('error: missing metadata');
  });
  test('reads the existing files that differ from the base, three dots', () => {
    const { dependencies, calls } = fake(['components/examples/browser/fixtures/card.svelte']);
    const plan = JSON.parse(run(['--json', '--base', 'origin/dev'], dependencies).output);
    expect(calls[0]).toEqual([
      'git',
      'diff',
      '--name-only',
      '--diff-filter=d',
      'origin/dev...HEAD',
    ]);
    expect(calls[1]).toEqual(['git', 'merge-base', 'origin/dev', 'HEAD']);
    expect(calls.at(-1)).toEqual([
      'git',
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      'merge-base',
      'HEAD',
    ]);
    expect(plan.fixture_slugs).toEqual(['card']);
    expect(plan.requires_full_run).toBe(false);
  });

  test('--changed-from replays a list, and the text names the rule that set requires_full_run', () => {
    const { dependencies, calls } = fake([]);
    const { output } = run(['--changed-from', 'landing.txt'], dependencies);
    expect(calls).toEqual([]);
    expect(output).toContain('requires_full_run: true');
    expect(output).toContain('packages/operative/src/durable/types.ts: persisted record');
  });

  test('a failed git diff is refused, with nothing planned', () => {
    expect(() => run([], fake([], 128).dependencies)).toThrow(UsageError);
    expect(() => run(['extra'], fake([]).dependencies)).toThrow(UsageError);
  });
});
