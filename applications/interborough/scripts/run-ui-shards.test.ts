import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, describe, expect, it } from 'bun:test';

import {
  selectedFilesFor,
  SELECTION_VARIABLE,
  splitBunTestArguments,
  writeManifest,
} from '../../../scripts/affected-tests-manifest.ts';
import {
  discoverTestFiles,
  forwardStopSignals,
  MINIMUM_FREE_MEMORY_BYTES,
  narrowToSelection,
  partitionIntoShards,
  runUiShards,
  SHARD_COUNT,
  SHARD_SILENCE_LIMIT_MS,
  shardReportName,
  startedFileOf,
  STOP_GRACE_MS,
  WATCH_INTERVAL_MS,
  type ShardProcess,
  type SpawnShard,
} from './run-ui-shards.ts';

const packageRoot = join(import.meta.dir, '..');
const scratch = mkdtempSync(join(tmpdir(), 'run-ui-shards-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function touch(directory: string, path: string): void {
  const absolute = join(directory, path);
  mkdirSync(join(absolute, '..'), { recursive: true });
  writeFileSync(absolute, '');
}

/** The arguments the UI half of the package's `test` script passes to `run-ui-shards.ts`. */
async function packageUiArguments(): Promise<string[]> {
  const manifest = (await Bun.file(join(packageRoot, 'package.json')).json()) as {
    scripts: Record<string, string>;
  };
  const command = manifest.scripts['test']
    ?.split('&&')
    .map((part) => part.trim())
    .find((part) => part.includes('scripts/run-ui-shards.ts'));
  if (command === undefined) throw new Error('`test` does not call scripts/run-ui-shards.ts');
  return command
    .slice(command.indexOf('run-ui-shards.ts') + 'run-ui-shards.ts'.length)
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^'(.*)'$/, '$1').replace(/='(.*)'$/, '=$1'));
}

function expectPartition(shards: readonly string[][], files: readonly string[]): void {
  const dealt = shards.flat();
  // No file in two shards, and none dropped.
  expect(new Set(dealt).size).toBe(dealt.length);
  expect(dealt.toSorted()).toEqual(files.toSorted());
}

describe('partitionIntoShards', () => {
  const files = Array.from(
    { length: 23 },
    (_, index) => `src/file-${String(index).padStart(2, '0')}.test.ts`,
  );

  it('deals every file to exactly one shard, round-robin over the sorted list', () => {
    const shards = partitionIntoShards(files.toReversed());
    expect(shards).toHaveLength(SHARD_COUNT);
    expectPartition(shards, files);
    for (const [index, file] of files.entries()) {
      expect(shards[index % SHARD_COUNT]).toContain(file);
    }
  });

  it('keeps the partition when there are fewer files than shards, and when there are none', () => {
    expectPartition(partitionIntoShards(files.slice(0, 2)), files.slice(0, 2));
    expect(
      partitionIntoShards(files.slice(0, 2)).filter((shard) => shard.length === 0),
    ).toHaveLength(2);
    expect(partitionIntoShards([])).toEqual([[], [], [], []]);
  });

  it('names a distinct report for every shard', () => {
    const names = Array.from({ length: SHARD_COUNT }, (_, index) => shardReportName(index + 1));
    expect(new Set(names).size).toBe(SHARD_COUNT);
    expect(names).toEqual(['ui-1', 'ui-2', 'ui-3', 'ui-4']);
  });
});

describe('discoverTestFiles', () => {
  it('honors roots and ignore patterns and skips node_modules', () => {
    const directory = join(scratch, 'discover');
    for (const path of [
      'src/a.test.ts',
      'src/b.spec.tsx',
      'src/not-a-test.ts',
      'src/slow.slow.test.ts',
      'src/host/h.test.ts',
      'src/node_modules/dependency/x.test.ts',
      'tests/e2e/e.test.ts',
      'tests/t.test.ts',
      'elsewhere/z.test.ts',
    ]) {
      touch(directory, path);
    }
    expect(
      discoverTestFiles(
        directory,
        ['src', 'tests'],
        ['**/*.slow.test.ts', 'src/host/**', 'tests/e2e/**'],
      ),
    ).toEqual(['src/a.test.ts', 'src/b.spec.tsx', 'tests/t.test.ts']);
  });

  it('takes a root that names a file as that one file, and skips a missing root', () => {
    const directory = join(scratch, 'discover-file-root');
    for (const path of ['src/a.test.ts', 'src/b.test.ts', 'src/not-a-test.ts']) {
      touch(directory, path);
    }
    expect(discoverTestFiles(directory, ['src/b.test.ts', 'src/missing.test.ts'], [])).toEqual([
      'src/b.test.ts',
    ]);
    // A file that is not a test file is not run just because it was named.
    expect(discoverTestFiles(directory, ['src/not-a-test.ts'], [])).toEqual([]);
  });

  it('finds the real UI suite without the host, slow, end-to-end or MCP app files', async () => {
    const { roots, ignorePatterns } = splitBunTestArguments(await packageUiArguments());
    const files = discoverTestFiles(packageRoot, roots, ignorePatterns);
    expect(files.length).toBeGreaterThan(50);
    expect(files).toContain('scripts/run-ui-shards.test.ts');
    for (const file of files) {
      expect(file).not.toMatch(/^src\/host\/|^tests\/e2e\/|^tests\/panels\/|\.slow\.test\.ts$/);
    }
    expectPartition(partitionIntoShards(files), files);
  });
});

describe('sharding under a selection', () => {
  const discovered = ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts', 'tests/d.test.ts'];

  it('runs every discovered file when nothing is selected or the whole workspace is', () => {
    expect(narrowToSelection(discovered, null)).toEqual(discovered);
    expect(narrowToSelection(discovered, 'all')).toEqual(discovered);
  });

  it('runs only the selected files that this lane discovers, and an empty selection runs nothing', () => {
    const selected = ['tests/d.test.ts', 'src/a.test.ts', 'src/host/host.test.ts'];
    const narrowed = narrowToSelection(discovered, selected);
    expect(narrowed).toEqual(['src/a.test.ts', 'tests/d.test.ts']);
    expectPartition(partitionIntoShards(narrowed), narrowed);
    expect(narrowToSelection(discovered, [])).toEqual([]);
  });

  it('reads the selection a manifest records for this workspace', () => {
    const root = join(scratch, 'selection');
    const directory = 'applications/interborough';
    const digest = writeManifest(
      {
        version: 1,
        workspaces: {
          [directory]: { mode: 'partial', files: ['src/b.test.ts', 'tests/d.test.ts'] },
        },
      },
      root,
    );
    const selected = selectedFilesFor({ [SELECTION_VARIABLE]: digest }, directory, root);
    expect(narrowToSelection(discovered, selected)).toEqual(['src/b.test.ts', 'tests/d.test.ts']);
    // A workspace the manifest omits has nothing selected.
    expect(selectedFilesFor({ [SELECTION_VARIABLE]: digest }, 'packages/other', root)).toEqual([]);
    expect(narrowToSelection(discovered, selectedFilesFor({}, directory, root))).toEqual(
      discovered,
    );
  });
});

/** A stand-in for a `bun test` child: it exits with `exitCode` after printing the two streams. */
function fakeChild(exitCode: number, standardOutput: string, standardError: string): ShardProcess {
  return {
    stdout: new Response(standardOutput).body as ReadableStream<Uint8Array>,
    stderr: new Response(standardError).body as ReadableStream<Uint8Array>,
    exited: Promise.resolve(exitCode),
    kill: () => undefined,
  };
}

describe('runUiShards', () => {
  const uiFlags = [
    '--config=./bunfig.ui.toml',
    '--path-ignore-patterns=**/*.slow.test.ts',
    '--path-ignore-patterns=src/host/**',
  ];

  /** A repository root with the package under `applications/interborough` and `count` UI tests. */
  function layout(name: string, count: number) {
    const repositoryRoot = join(scratch, name);
    const directory = 'applications/interborough';
    const packageDirectory = join(repositoryRoot, directory);
    const files = Array.from(
      { length: count },
      (_, index) => `src/lib/unit-${String(index).padStart(2, '0')}.test.ts`,
    );
    for (const file of files) touch(packageDirectory, file);
    touch(packageDirectory, 'src/host/host.test.ts');
    touch(packageDirectory, 'src/lib/skipped.slow.test.ts');
    const junit = join(packageDirectory, 'test-output', 'junit');
    for (const stale of ['ui.xml', 'ui-9.xml', 'fast.xml']) touch(junit, stale);
    return { repositoryRoot, directory, packageDirectory, files, junit };
  }

  /** Run with a fake spawner and report each command it was given, the output, and the exit code. */
  async function run(
    setup: ReturnType<typeof layout>,
    environment: Record<string, string | undefined>,
    exitCodes: readonly number[] = [],
    extraArguments: readonly string[] = [],
  ) {
    const commands: string[][] = [];
    const environments: Record<string, string | undefined>[] = [];
    const directories: string[] = [];
    const spawn: SpawnShard = (command, options) => {
      commands.push(command);
      environments.push(options.env);
      directories.push(options.cwd);
      const exitCode = exitCodes[commands.length - 1] ?? 0;
      return fakeChild(exitCode, `out ${commands.length}\n`, `err ${commands.length}\n`);
    };
    const out: string[] = [];
    const err: string[] = [];
    const subscribed: string[] = [];
    const exitCode = await runUiShards([...uiFlags, 'src', ...extraArguments], {
      packageRoot: setup.packageDirectory,
      repositoryRoot: setup.repositoryRoot,
      environment,
      spawn,
      subscribe: (signal) => {
        subscribed.push(signal);
      },
      writeStandardOutput: (text) => out.push(text),
      writeStandardError: (text) => err.push(text),
    });
    return {
      commands,
      environments,
      directories,
      out: out.join(''),
      err: err.join(''),
      exitCode,
      subscribed,
    };
  }

  it('measures the same shards one at a time and retains a failure while finishing the rest', async () => {
    const setup = layout('measure', 10);
    const ordinary = await run(setup, {});
    const commands: string[][] = [];
    const finished: number[] = [];
    const code = await runUiShards([...uiFlags, 'src'], {
      packageRoot: setup.packageDirectory,
      repositoryRoot: setup.repositoryRoot,
      environment: { CORVIDAE_MEASURE_TEST_DURATIONS: '1' },
      subscribe: () => undefined,
      writeStandardError: () => undefined,
      writeStandardOutput: () => {
        finished.push(commands.length);
      },
      spawn(command) {
        commands.push(command);
        return fakeChild(commands.length === 2 ? 7 : 0, '', '');
      },
    });
    expect(commands).toEqual(ordinary.commands);
    expect(finished).toEqual([1, 2, 3, 4]);
    expect(code).toBe(7);
  });

  it('does not launch queued shards after measurement is interrupted', async () => {
    const setup = layout('interrupt-measurement', 8);
    let interrupt: () => void = () => undefined;
    let started = 0;
    const code = await runUiShards([...uiFlags, 'src'], {
      packageRoot: setup.packageDirectory,
      repositoryRoot: setup.repositoryRoot,
      environment: { CORVIDAE_MEASURE_TEST_DURATIONS: '1' },
      subscribe(signal, handler) {
        if (signal === 'SIGTERM') interrupt = handler;
      },
      writeStandardError: () => undefined,
      writeStandardOutput: () => interrupt(),
      spawn() {
        started++;
        return fakeChild(0, '', '');
      },
    });
    expect(started).toBe(1);
    expect(code).not.toBe(0);
  });

  const filesOf = (command: string[]) => command.filter((token) => token.startsWith('./'));

  it('runs every discovered file exactly once across shards with their own reports', async () => {
    const setup = layout('run-all', 10);
    const result = await run(setup, { KEEP: 'yes' });
    expect(result.commands).toHaveLength(SHARD_COUNT);
    expect(result.commands.map((command) => command[2])).toEqual([
      '--report-name=ui-1',
      '--report-name=ui-2',
      '--report-name=ui-3',
      '--report-name=ui-4',
    ]);
    for (const command of result.commands) {
      expect(command.slice(0, 2)).toEqual([
        'bun',
        join(setup.repositoryRoot, 'scripts', 'bun-test-junit.ts'),
      ]);
      expect(command).toContain('--config=./bunfig.ui.toml');
    }
    expectPartition(
      result.commands.map((command) => filesOf(command).map((file) => file.slice(2))),
      setup.files,
    );
    expect(result.directories).toEqual(Array(SHARD_COUNT).fill(setup.packageDirectory));
    expect(result.environments.every((environment) => environment['KEEP'] === 'yes')).toBe(true);
    expect(result.subscribed).toEqual(['SIGINT', 'SIGTERM']);
    expect(result.exitCode).toBe(0);
    expect(result.out).toContain('ui shard 1/4: 3 files, exit 0');
    expect(result.out).toContain('out 1');
    expect(result.err).toContain('err 4');
    // The single-process report and earlier shard reports go; the host lane's report stays.
    expect(existsSync(join(setup.junit, 'ui.xml'))).toBe(false);
    expect(existsSync(join(setup.junit, 'ui-9.xml'))).toBe(false);
    expect(existsSync(join(setup.junit, 'fast.xml'))).toBe(true);
  });

  it('selects each original partition with its report and does not forward the option', async () => {
    const setup = layout('run-individual', 13);
    const all = await run(setup, {});
    const individual = await Promise.all(
      Array.from({ length: SHARD_COUNT }, (_, index) =>
        run(setup, {}, [], [`--ui-shard=${index + 1}`]),
      ),
    );
    for (const [index, result] of individual.entries()) {
      const expected = all.commands[index];
      if (expected === undefined) throw new Error(`Missing original shard ${index + 1}`);
      expect(result.exitCode).toBe(0);
      expect(result.commands).toEqual([expected]);
      expect(result.commands[0]?.some((argument) => argument.startsWith('--ui-shard'))).toBe(false);
    }
    expectPartition(
      individual.flatMap((result) =>
        result.commands.map((command) => filesOf(command).map((file) => file.slice(2))),
      ),
      setup.files,
    );
  });

  it('removes only the selected shard report when running one partition', async () => {
    const setup = layout('selected-report', 8);
    writeFileSync(join(setup.junit, 'ui-1.xml'), 'old 1');
    writeFileSync(join(setup.junit, 'ui-2.xml'), 'old 2');
    await run(setup, {}, [], ['--ui-shard=1']);
    expect(existsSync(join(setup.junit, 'ui-1.xml'))).toBe(false);
    expect(existsSync(join(setup.junit, 'ui-2.xml'))).toBe(true);
  });

  it('rejects invalid or duplicate shard options before starting a child', async () => {
    const setup = layout('invalid-shard', 4);
    for (const options of [
      ['--ui-shard=0'],
      ['--ui-shard=5'],
      ['--ui-shard=1.0'],
      ['--ui-shard'],
      ['--ui-shard=1', '--ui-shard=2'],
    ]) {
      const result = await run(setup, {}, [], options);
      expect(result.exitCode).toBe(1);
      expect(result.commands).toEqual([]);
      expect(result.err).toContain('--ui-shard must occur once');
    }
  });

  it('starts no more shards than there are files and returns the first failing exit code', async () => {
    const setup = layout('run-few', 2);
    const result = await run(setup, {}, [0, 7]);
    expect(result.commands).toHaveLength(2);
    expect(result.exitCode).toBe(7);
  });

  it('runs only the selected files, hands the shards no selection, and runs nothing when it is empty', async () => {
    const setup = layout('run-selected', 6);
    const chosen = [setup.files[4] as string, setup.files[1] as string];
    const digest = writeManifest(
      { version: 1, workspaces: { [setup.directory]: { mode: 'partial', files: chosen } } },
      setup.repositoryRoot,
    );
    const selected = await run(setup, { [SELECTION_VARIABLE]: digest });
    expectPartition(
      selected.commands.map((command) => filesOf(command).map((file) => file.slice(2))),
      chosen,
    );
    expect(selected.environments.every((environment) => !(SELECTION_VARIABLE in environment))).toBe(
      true,
    );

    const emptyDigest = writeManifest({ version: 1, workspaces: {} }, setup.repositoryRoot);
    const empty = await run(setup, { [SELECTION_VARIABLE]: emptyDigest });
    expect(empty.commands).toHaveLength(0);
    expect(empty.exitCode).toBe(0);
    expect(empty.out).toContain('nothing to run');
    expect(existsSync(join(setup.junit, 'ui-9.xml'))).toBe(false);
  });
});

describe('forwardStopSignals', () => {
  it('passes the signal it received to every shard still running', () => {
    const handlers = new Map<string, () => void>();
    const killed: string[] = [];
    const child = {
      kill: (signal?: string) => killed.push(`${signal}`),
    } as unknown as ShardProcess;
    forwardStopSignals(new Set([child, child]), (signal, handler) => handlers.set(signal, handler));
    expect([...handlers.keys()]).toEqual(['SIGINT', 'SIGTERM']);
    handlers.get('SIGTERM')?.();
    expect(killed).toEqual(['SIGTERM']);
  });
});

describe('the hang watchdog', () => {
  /**
   * A child that writes `standardOutput`, then neither writes nor exits until it is killed.
   * `drained` turns true once the runner has read the output and asked for more.
   */
  /**
   * A shard that writes `standardOutput` and then nothing. A signal it doesn't ignore ends it; with
   * `pipesStayOpen`, its output stays open after it ends, as when its tests outlive it.
   */
  function hangingChild(
    standardOutput: string,
    behaviour: { ignores?: readonly string[]; pipesStayOpen?: boolean } = {},
  ): ShardProcess & { killedWith: string[]; drained: () => boolean } {
    const killedWith: string[] = [];
    let release: (code: number) => void = () => undefined;
    let closeOut: () => void = () => undefined;
    let closeErr: () => void = () => undefined;
    let sent = false;
    let askedForMore = false;
    let ended = false;
    const exited = new Promise<number>((resolve) => (release = resolve));
    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        closeOut = () => controller.close();
      },
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode(standardOutput));
          return;
        }
        askedForMore = true;
        return new Promise<void>(() => undefined);
      },
    });
    const stderr = new ReadableStream<Uint8Array>({
      start(controller) {
        closeErr = () => controller.close();
      },
    });
    return {
      stdout,
      stderr,
      exited,
      killedWith,
      drained: () => askedForMore,
      kill: (signal) => {
        killedWith.push(String(signal));
        if (ended || behaviour.ignores?.includes(String(signal))) return;
        ended = true;
        if (!behaviour.pipesStayOpen) {
          closeOut();
          closeErr();
        }
        release(signal === 'SIGKILL' ? 137 : 143);
      },
    };
  }

  /** One UI test file, a fake clock, and a watchdog the test fires by hand. */
  function harness(name: string, child: ShardProcess, freeBytes: () => number) {
    const repositoryRoot = join(scratch, name);
    const packageDirectory = join(repositoryRoot, 'applications/interborough');
    touch(packageDirectory, 'src/lib/only.test.ts');
    let clock = 0;
    let check: () => void = () => undefined;
    const out: string[] = [];
    const err: string[] = [];
    const run = runUiShards(['src'], {
      packageRoot: packageDirectory,
      repositoryRoot,
      environment: {},
      spawn: () => child,
      subscribe: () => undefined,
      writeStandardOutput: (text) => out.push(text),
      writeStandardError: (text) => err.push(text),
      now: () => clock,
      every: (_milliseconds, callback) => {
        check = callback;
        return () => undefined;
      },
      freeMemory: freeBytes,
    });
    return {
      run,
      /** One watchdog check, `milliseconds` after the last on the clock. */
      advance: (milliseconds: number) => {
        clock += milliseconds;
        check();
      },
      /** `milliseconds` of awake time, checked at the watchdog's interval. */
      pass: (milliseconds: number) => {
        for (let passed = 0; passed < milliseconds; passed += WATCH_INTERVAL_MS) {
          clock += WATCH_INTERVAL_MS;
          check();
        }
      },
      out,
      err,
    };
  }

  it('stops a shard that writes nothing past the silence limit and reports where it was', async () => {
    const child = hangingChild('src/lib/only.test.ts:\n(pass) one\n');
    const setup = harness('silent', child, () => 8 * 1024 ** 3);
    await waitUntil(child.drained, { message: 'the shard output to be read' });
    setup.pass(SHARD_SILENCE_LIMIT_MS - WATCH_INTERVAL_MS);
    expect(child.killedWith).toEqual([]);
    setup.pass(WATCH_INTERVAL_MS);
    expect(await setup.run).toBe(1);
    expect(child.killedWith).toEqual(['SIGTERM']);
    const report = setup.err.join('');
    expect(report).toContain('ui shard 1 wrote nothing for 10 minutes');
    expect(report).toContain('(pass) one');
  });

  it('counts silence in awake time, so a host that slept through the suite does not stop it', async () => {
    const child = hangingChild('src/lib/only.test.ts:\n(pass) one\n');
    const setup = harness('asleep', child, () => 8 * 1024 ** 3);
    await waitUntil(child.drained, { message: 'the shard output to be read' });
    setup.advance(60 * 60_000);
    setup.advance(WATCH_INTERVAL_MS);
    expect(child.killedWith).toEqual([]);
    setup.pass(SHARD_SILENCE_LIMIT_MS);
    expect(await setup.run).toBe(1);
  });

  it('sends SIGKILL to a stopped shard that SIGTERM did not end, once the grace has passed', async () => {
    const child = hangingChild('src/lib/only.test.ts:\n(pass) one\n', { ignores: ['SIGTERM'] });
    const setup = harness('stubborn', child, () => 8 * 1024 ** 3);
    await waitUntil(child.drained, { message: 'the shard output to be read' });
    setup.pass(SHARD_SILENCE_LIMIT_MS);
    expect(child.killedWith).toEqual(['SIGTERM']);
    setup.pass(STOP_GRACE_MS - WATCH_INTERVAL_MS);
    expect(child.killedWith).toEqual(['SIGTERM']);
    setup.pass(WATCH_INTERVAL_MS);
    expect(await setup.run).toBe(1);
    expect(child.killedWith).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('finishes a stopped shard whose tests outlive it and hold its output open', async () => {
    const child = hangingChild('src/lib/only.test.ts:\n(pass) one\n', { pipesStayOpen: true });
    const setup = harness('orphaned', child, () => 8 * 1024 ** 3);
    await waitUntil(child.drained, { message: 'the shard output to be read' });
    setup.pass(SHARD_SILENCE_LIMIT_MS);
    expect(await setup.run).toBe(1);
    expect(setup.out.join('')).toContain('(pass) one');
  });

  it('writes one snapshot when free memory falls below the floor, and keeps running', async () => {
    const child = hangingChild('src/lib/only.test.ts:\n(pass) one\n');
    let free = 8 * 1024 ** 3;
    const setup = harness('memory', child, () => free);
    await waitUntil(child.drained, { message: 'the shard output to be read' });
    setup.advance(1000);
    expect(setup.err.join('')).not.toContain('run-ui-shards:');
    free = MINIMUM_FREE_MEMORY_BYTES - 1;
    setup.advance(1000);
    setup.advance(1000);
    expect(child.killedWith).toEqual([]);
    const snapshot = setup.err.join('');
    expect(snapshot.split('free memory fell to').length - 1).toBe(1);
    expect(snapshot).toContain('still running, this is where each shard was');
    expect(snapshot).toContain('(pass) one');
    setup.pass(SHARD_SILENCE_LIMIT_MS);
    expect(await setup.run).toBe(1);
    expect(child.killedWith).toEqual(['SIGTERM']);
  });

  it('writes no report for a shard that finishes', async () => {
    const setup = harness('healthy', fakeChild(0, 'done\n', ''), () => 8 * 1024 ** 3);
    expect(await setup.run).toBe(0);
    setup.advance(SHARD_SILENCE_LIMIT_MS * 2);
    expect(setup.err.join('')).not.toContain('run-ui-shards:');
    expect(setup.out.join('')).toContain('exit 0');
  });
});

describe('the progress recording', () => {
  const recordingLine = (line: string) => JSON.parse(line) as Record<string, unknown>;

  /** Two test files, so shards 1 and 2 each run one; shard 1 runs two when `files` is 3. */
  function twoShardRun(name: string, extraArguments: string[], files = 2) {
    const repositoryRoot = join(scratch, name);
    const packageDirectory = join(repositoryRoot, 'applications/interborough');
    for (let index = 0; index < files; index += 1) {
      touch(packageDirectory, `src/lib/unit-${index}.test.ts`);
    }
    const commands: string[][] = [];
    let clock = 0;
    let check: () => void = () => undefined;
    let free = 8 * 1024 ** 3;
    const spawn: SpawnShard = (command) => {
      commands.push(command);
      const own = command.filter((token) => token.startsWith('./')).map((file) => file.slice(2));
      const output = own.map((file) => `${file}:\n(pass) a test\n`).join('\n');
      return fakeChild(0, '', output);
    };
    const run = runUiShards(['src', ...extraArguments], {
      packageRoot: packageDirectory,
      repositoryRoot,
      environment: {},
      spawn,
      subscribe: () => undefined,
      writeStandardOutput: () => undefined,
      writeStandardError: () => undefined,
      now: () => clock,
      every: (_milliseconds, callback) => {
        check = () => {
          clock += 5000;
          callback();
        };
        return () => undefined;
      },
      freeMemory: () => free,
    });
    return {
      run,
      commands,
      packageDirectory,
      sample: () => check(),
      setFree: (bytes: number) => (free = bytes),
    };
  }

  it('recognizes the line bun test prints when it starts a file', () => {
    expect(startedFileOf('src/lib/a.test.ts:')).toBe('src/lib/a.test.ts');
    expect(startedFileOf('./src/lib/a.spec.tsx:')).toBe('src/lib/a.spec.tsx');
    expect(startedFileOf('(pass) src/lib/a.test.ts: a test')).toBeNull();
    expect(startedFileOf('src/lib/not-a-test.ts:')).toBeNull();
    expect(startedFileOf('src/lib/a.test.ts')).toBeNull();
  });

  it("records each shard's files started and finished, and memory samples, to the named file", async () => {
    const path = join(scratch, 'recording-run', 'progress.ndjson');
    mkdirSync(join(path, '..'), { recursive: true });
    const setup = twoShardRun('recording-run', [`--progress-recording=${path}`], 3);
    // The sample is taken while the watchdog runs, before the shards are read to their end.
    setup.sample();
    setup.setFree(900 * 1024 ** 2);
    setup.sample();
    expect(await setup.run).toBe(0);
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n').map(recordingLine);
    expect(lines[0]).toEqual({ event: 'run-started', at: 0, files: 3, shards: 4 });
    const samples = lines.filter((line) => line['event'] === 'sample');
    expect(samples.map((sample) => sample['availableBytes'])).toEqual([
      8 * 1024 ** 3,
      900 * 1024 ** 2,
    ]);
    expect(samples[1]?.['at']).toBe(10_000);
    const ofShard = (shard: number) =>
      lines
        .filter((line) => line['shard'] === shard)
        .map((line) => `${String(line['event'])} ${String(line['file'] ?? line['exitCode'])}`);
    expect(ofShard(1)).toEqual([
      'file-started src/lib/unit-0.test.ts',
      'file-finished src/lib/unit-0.test.ts',
      'shard-exited 0',
    ]);
    expect(ofShard(2)).toEqual([
      'file-started src/lib/unit-1.test.ts',
      'file-finished src/lib/unit-1.test.ts',
      'shard-exited 0',
    ]);
    // The option is the script's own, so it never reaches the shards.
    for (const command of setup.commands) {
      expect(command.some((token) => token.includes('--progress-recording'))).toBe(false);
    }
  });

  it('records to nothing when the option is absent, and names a file when it is present', async () => {
    const lines: string[] = [];
    const repositoryRoot = join(scratch, 'recording-injected');
    const packageDirectory = join(repositoryRoot, 'applications/interborough');
    touch(packageDirectory, 'src/lib/only.test.ts');
    const errors: string[] = [];
    const dependencies = {
      packageRoot: packageDirectory,
      repositoryRoot,
      environment: {},
      spawn: (() => fakeChild(0, '', 'src/lib/only.test.ts:\n')) as SpawnShard,
      subscribe: () => undefined,
      writeStandardOutput: () => undefined,
      writeStandardError: (text: string) => errors.push(text),
      recordProgress: (line: string) => lines.push(line),
    };
    expect(await runUiShards(['src'], dependencies)).toBe(0);
    expect(lines.map((line) => recordingLine(line)['event'])).toContain('file-started');
    expect(await runUiShards(['src', '--progress-recording='], dependencies)).toBe(1);
    expect(errors.join('')).toContain('--progress-recording must occur once and name a file');
  });

  it('keeps what it recorded when the run is stopped, and says so', async () => {
    const path = join(scratch, 'recording-stopped.ndjson');
    let killChild: () => void = () => undefined;
    const child = {
      stdout: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('src/lib/only.test.ts:\n'));
        },
      }),
      stderr: new ReadableStream<Uint8Array>(),
      exited: new Promise<number>((resolve) => {
        killChild = () => resolve(143);
      }),
      kill: () => killChild(),
    };
    const repositoryRoot = join(scratch, 'recording-stopped');
    const packageDirectory = join(repositoryRoot, 'applications/interborough');
    touch(packageDirectory, 'src/lib/only.test.ts');
    let clock = 0;
    let check: () => void = () => undefined;
    const run = runUiShards(['src', `--progress-recording=${path}`], {
      packageRoot: packageDirectory,
      repositoryRoot,
      environment: {},
      spawn: () => child,
      subscribe: () => undefined,
      writeStandardOutput: () => undefined,
      writeStandardError: () => undefined,
      now: () => clock,
      every: (_milliseconds, callback) => {
        check = callback;
        return () => undefined;
      },
      freeMemory: () => 8 * 1024 ** 3,
    });
    await waitUntil(() => existsSync(path), { message: 'the file start to be recorded' });
    for (let passed = 0; passed < SHARD_SILENCE_LIMIT_MS; passed += WATCH_INTERVAL_MS) {
      clock += WATCH_INTERVAL_MS;
      check();
    }
    expect(await run).toBe(1);
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n').map(recordingLine);
    expect(lines.at(-1)?.['event']).not.toBe('sample');
    const stop = lines.find((line) => line['event'] === 'run-stopped');
    expect(stop?.['reason']).toContain('ui shard 1 wrote nothing for 10 minutes');
    const lastSample = lines.filter((line) => line['event'] === 'sample').at(-1);
    expect(lastSample?.['shards']).toEqual([
      {
        shard: 1,
        file: 'src/lib/only.test.ts',
        silentMs: SHARD_SILENCE_LIMIT_MS,
      },
    ]);
  });
});
