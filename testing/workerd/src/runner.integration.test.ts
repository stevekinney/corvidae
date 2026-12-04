import { describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { Miniflare } from 'miniflare';

import { loadSuite, type RunSuiteOptions } from './load-suite.ts';
import { runSuiteInWorkerd } from './runner.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;

type ChildResult = { exitCode: number; output: string };

async function runChild(
  hostFile: string,
  args: readonly string[],
  environment: Record<string, string> = {},
): Promise<ChildResult> {
  const child = spawnWithHangGuard([process.execPath, 'test', ...args, hostFile], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...environment },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, output: `${stdout}\n${stderr}` };
}

function isRunning(processIdentifier: number): boolean {
  try {
    process.kill(processIdentifier, 0);
    return true;
  } catch {
    return false;
  }
}

// The cases of the main fixture suite register as this file's own cases: AC3, AC6, AC9, AC11, AC14.
await runSuiteInWorkerd({
  suite: fixture('main.workerd-suite.ts'),
  durableObjects: { COUNTER: 'Counter' },
  durableObjectClasses: { Counter: fixture('counter-durable-object.ts') },
  modules: {
    'virtual:workerd-testing-fixture-dependency': fixture('fixture-dependency-substitute.ts'),
  },
});

// A child `bun test` is the behavior under test for these two, so each runs at module scope.
const recordDirectory = await mkdtemp(join(tmpdir(), 'workerd-testing-runner-'));
const reportFile = join(recordDirectory, 'names.xml');
const names = await runChild(fixture('names.workerd-host.ts'), [
  '--reporter=junit',
  `--reporter-outfile=${reportFile}`,
]);
const report = await readFile(reportFile, 'utf8');
const reportedNames = [...report.matchAll(/<testcase name="([^"]*)"/g)].map((match) => match[1]);
const pidFile = join(recordDirectory, 'workerd.pid');
// The timeout bounds this deliberately hung child only, and no duration is asserted.
const hung = await runChild(fixture('hung.workerd-host.ts'), ['--timeout', '2000'], {
  WORKERD_TESTING_PID_FILE: pidFile,
});
const hungWorkerdIdentifier = Number(await readFile(pidFile, 'utf8'));
await rm(recordDirectory, { recursive: true });

async function rejection(options: RunSuiteOptions): Promise<Error> {
  try {
    await loadSuite(options);
  } catch (failure) {
    return failure as Error;
  }
  throw new Error('Expected loadSuite to reject');
}

describe('reported case names', () => {
  test('joins the describe path with a greater-than sign', () => {
    expect(names.exitCode).toBe(0);
    expect(reportedNames).toEqual([
      'outer &gt; inner &gt; leaf',
      'outer &gt; sibling',
      'root level',
    ]);
  });
});

describe('suite problems', () => {
  test('two cases with the same full name fail the file and name the duplicate', async () => {
    const failure = await rejection({ suite: fixture('duplicate-names.workerd-suite.ts') });
    expect(failure.message).toContain('"group > same name"');
  });

  test('a second call in one file throws', async () => {
    const failure = await runSuiteInWorkerd({ suite: fixture('nested.workerd-suite.ts') }).then(
      () => undefined,
      (thrown: unknown) => thrown as Error,
    );
    expect(failure?.message).toContain('one call per test file');
  });

  test('a suite with no cases names the suite path', async () => {
    const suite = fixture('no-cases.workerd-suite.ts');
    const failure = await rejection({ suite });
    expect(failure.message).toContain(suite);
    expect(failure.message).toContain('no cases');
  });

  test('a suite that throws while loading fails the listing', async () => {
    const failure = await rejection({ suite: fixture('throws-while-loading.workerd-suite.ts') });
    expect(failure.message).toContain('Unable to list the cases');
  });

  test('a durable object binding may not take the reserved name', async () => {
    const failure = await rejection({
      suite: fixture('nested.workerd-suite.ts'),
      durableObjects: { __WORKERD_TESTING_RUNNER: 'Anything' },
    });
    expect(failure.message).toContain('__WORKERD_TESTING_RUNNER');
  });

  test('a suite outside the working directory names the rule', async () => {
    const failure = await rejection({ suite: '/elsewhere/outside.workerd-suite.ts' });
    expect(failure.message).toContain('outside the working directory');
  });
});

describe('refused bun:test members', () => {
  test('importing a member the stand-in lacks fails the bundle and names it', async () => {
    const failure = await rejection({ suite: fixture('unsupported-import.workerd-suite.ts') });
    expect(failure.message).toContain('setSystemTime');
  });

  test('importing jest, as @lostgradient/testing fake timers do, fails the bundle and names it', async () => {
    const failure = await rejection({ suite: fixture('unsupported-jest-import.workerd-suite.ts') });
    expect(failure.message).toContain('"jest"');
  });

  for (const [file, modifier] of [
    ['refused-describe-each.workerd-suite.ts', 'describe.each'],
    ['refused-test-skip.workerd-suite.ts', 'test.skip'],
    ['refused-test-only.workerd-suite.ts', 'test.only'],
    ['refused-test-todo.workerd-suite.ts', 'test.todo'],
  ] as const) {
    test(`${modifier} fails the suite and names the modifier`, async () => {
      const failure = await rejection({ suite: fixture(file) });
      expect(failure.message).toContain(modifier);
    });
  }
});

describe('a suite inside a package that declares no side effects', () => {
  test('still registers its cases', async () => {
    const loaded = await loadSuite({
      suite: fixture('side-effect-free/registers.workerd-suite.ts'),
    });
    try {
      expect(loaded.cases.map(({ name }) => name)).toEqual([
        'registers although its package declares no side effects',
      ]);
    } finally {
      await loaded.dispose();
    }
  });
});

describe('scopes under a name filter', () => {
  test("a group's afterAll runs before the next group's first case when its last case is not run", async () => {
    const loaded = await loadSuite({ suite: fixture('filtered-scopes.workerd-suite.ts') });
    try {
      const byName = new Map(loaded.cases.map(({ id, name }) => [name, id]));
      await loaded.run(byName.get('first > selected')!);
      await loaded.run(byName.get('second > sees the first group closed')!);
    } finally {
      await loaded.dispose();
    }
  });

  test('a case whose group already finished fails and says to run cases in order', async () => {
    const loaded = await loadSuite({ suite: fixture('filtered-scopes.workerd-suite.ts') });
    try {
      const byName = new Map(loaded.cases.map(({ id, name }) => [name, id]));
      await loaded.run(byName.get('first > selected')!);
      await loaded.run(byName.get('second > sees the first group closed')!);
      const failure = await loaded.run(byName.get('first > excluded')!).then(
        () => undefined,
        (thrown: unknown) => thrown as Error,
      );
      expect(failure?.message).toContain('registration order');
    } finally {
      await loaded.dispose();
    }
  });
});

describe('refused shapes', () => {
  test('an asynchronous describe callback fails the suite and says why', async () => {
    const failure = await rejection({ suite: fixture('refused-async-describe.workerd-suite.ts') });
    expect(failure.message).toContain('describe callback must be synchronous');
  });

  test('expect.assertions and expect.hasAssertions fail their case and name themselves', async () => {
    const loaded = await loadSuite({ suite: fixture('refused-assertion-counts.workerd-suite.ts') });
    try {
      for (const { id, name } of loaded.cases) {
        const failure = await loaded.run(id).then(
          () => undefined,
          (thrown: unknown) => thrown as Error,
        );
        expect(failure?.message, `${name} should be refused`).toContain(`expect.${name}`);
      }
    } finally {
      await loaded.dispose();
    }
  });
});

describe('a package path with a space in it', () => {
  test('bundles and runs a suite', async () => {
    // Inside the package, so the copy resolves this package's dependencies as the original does.
    const source = new URL('.', import.meta.url).pathname;
    const parent = await mkdtemp(join(dirname(source), 'tmp-space-'));
    const copy = join(parent, 'with space', 'src');
    try {
      await cp(source, copy, { recursive: true });
      const copied: typeof import('./load-suite.ts') = await import(join(copy, 'load-suite.ts'));
      const loaded = await copied.loadSuite({
        suite: join(copy, 'fixtures', 'nested.workerd-suite.ts'),
      });
      try {
        await loaded.run(0);
      } finally {
        await loaded.dispose();
      }
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});

describe('failing cases', () => {
  test('a failing matcher carries the diff and a frame naming the suite source', async () => {
    const suite = fixture('failing-equal.workerd-suite.ts');
    const loaded = await loadSuite({ suite });
    try {
      const failure = await loaded.run(0).then(
        () => undefined,
        (thrown: unknown) => thrown as Error,
      );
      expect(failure?.message).toContain('- Expected');
      expect(failure?.message).toContain('+ Received');
      const line = readFileSync(suite, 'utf8')
        .split('\n')
        .findIndex((text) => text.includes('toEqual'));
      expect(failure?.stack).toContain(`${suite}:${line + 1}:`);
    } finally {
      await loaded.dispose();
    }
  });

  test('every supported matcher fails its failing case, and snapshots name themselves', async () => {
    const loaded = await loadSuite({ suite: fixture('failing-matchers.workerd-suite.ts') });
    try {
      expect(loaded.cases.map(({ name }) => name)).toEqual([
        'toBe',
        'toEqual',
        'toStrictEqual',
        'toContain',
        'toHaveLength',
        'toBeNull',
        'toBeDefined',
        'toBeUndefined',
        'toBeTruthy',
        'toBeFalsy',
        'toMatchObject',
        'toThrow',
        'not',
        'toMatchSnapshot',
      ]);
      for (const { id, name } of loaded.cases) {
        const failure = await loaded.run(id).then(
          () => undefined,
          (thrown: unknown) => thrown as Error,
        );
        expect(failure, `${name} should fail`).toBeInstanceOf(Error);
        if (name === 'toMatchSnapshot') expect(failure?.message).toContain('toMatchSnapshot');
      }
    } finally {
      await loaded.dispose();
    }
  });
});

describe('a case that never settles', () => {
  test('is reported by bun test under its own name and leaves no workerd behind', () => {
    expect(hung.exitCode).not.toBe(0);
    expect(hung.output).toContain('never settles');
    expect(hung.output).toContain('timed out');
    expect(isRunning(hungWorkerdIdentifier)).toBe(false);
  });
});

describe('disposal', () => {
  test('a failure while listing disposes the instance', async () => {
    const dispose = spyOn(Miniflare.prototype, 'dispose');
    try {
      await rejection({ suite: fixture('no-cases.workerd-suite.ts') });
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      dispose.mockRestore();
    }
  });

  test('a failure while bundling starts nothing, so nothing is left to dispose', async () => {
    const dispose = spyOn(Miniflare.prototype, 'dispose');
    try {
      await rejection({ suite: fixture('unsupported-import.workerd-suite.ts') });
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      dispose.mockRestore();
    }
  });

  test('finishing a loaded suite disposes it once', async () => {
    const dispose = spyOn(Miniflare.prototype, 'dispose');
    try {
      const loaded = await loadSuite({ suite: fixture('nested.workerd-suite.ts') });
      await loaded.run(0);
      await loaded.finish();
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      dispose.mockRestore();
    }
  });
});
