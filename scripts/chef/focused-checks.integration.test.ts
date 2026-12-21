import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitUntil } from '../../testing/testing/src/wait-until.ts';
import { activeStep, executeStep, interruptActiveStep, run, runChecks } from './focused-checks.ts';
import type { Runner } from './process-runner.ts';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A step that starts a grandchild, records its pid, and then waits on it. */
function stepWithGrandchild(file: string): string[] {
  return ['sh', '-c', `sleep 600 & echo $! > ${file}; wait`];
}

async function grandchildPid(file: string, finished: () => boolean = () => false): Promise<number> {
  const read = async () => {
    const text = (await Bun.file(file).exists()) ? await readFile(file, 'utf8') : '';
    return text.trim();
  };
  await waitUntil(async () => {
    if (finished()) throw new Error('focused checks ended before the child became ready');
    return (await read()) !== '';
  });
  return Number(await read());
}

// The real processes run at module scope, so their boot is not on the per-test clock.

const hangDirectory = await mkdtemp(join(tmpdir(), 'focused-group-'));
const hangFile = join(hangDirectory, 'pid');
const hangEnded = executeStep(stepWithGrandchild(hangFile), hangDirectory, false, 500);
const hangPid = await grandchildPid(hangFile);
const hangResult = await hangEnded;
await waitUntil(() => !alive(hangPid));

const exitDirectory = await mkdtemp(join(tmpdir(), 'focused-group-'));
const exitFile = join(exitDirectory, 'pid');
const exitCode = await executeStep(
  ['sh', '-c', `sleep 600 & echo $! > ${exitFile}`],
  exitDirectory,
  false,
);
const exitPid = await grandchildPid(exitFile);
await waitUntil(() => !alive(exitPid));

const interruptDirectory = await mkdtemp(join(tmpdir(), 'focused-group-'));
const interruptFile = join(interruptDirectory, 'pid');
activeStep.name = 'tests';
const interruptEnded = executeStep(stepWithGrandchild(interruptFile), interruptDirectory, false);
const interruptPid = await grandchildPid(interruptFile);
const interruptLines: string[] = [];
const interruptCode = await interruptActiveStep('SIGTERM', (line) => interruptLines.push(line));
const interruptResult = await interruptEnded;
await waitUntil(() => !alive(interruptPid));
activeStep.name = undefined;

const trappedDirectory = await mkdtemp(join(tmpdir(), 'focused-group-'));
const trappedFile = join(trappedDirectory, 'pid');
const trappedEnded = executeStep(
  ['sh', '-c', `trap 'exit 0' TERM; sleep 600 & echo $! > ${trappedFile}; wait`],
  trappedDirectory,
  false,
);
const trappedPid = await grandchildPid(trappedFile);
const trappedCode = await interruptActiveStep('SIGTERM', () => {});
const trappedResult = await trappedEnded;
await waitUntil(() => !alive(trappedPid));

for (const directory of [hangDirectory, exitDirectory, interruptDirectory, trappedDirectory])
  await rm(directory, { recursive: true, force: true });

const savedInterruption = await (async () => {
  const root = await mkdtemp(join(tmpdir(), 'focused-interrupted-'));
  const head = 'c'.repeat(40);
  const runner: Runner = (command) => {
    const text = command.join(' ');
    const output = text.startsWith('git merge-base')
      ? 'base-sha\n'
      : text === 'git rev-parse HEAD'
        ? `${head}\n`
        : text.startsWith('git diff --name-only')
          ? 'scripts/chef/example.ts\n'
          : text.startsWith('git diff --numstat')
            ? '1\t0\tscripts/chef/example.ts\n'
            : '';
    return { code: 0, stdout: output, stderr: '' };
  };
  const file = join(root, 'pid');
  let count = 0;
  let interruptAt = 1;
  const interruption: { signal?: NodeJS.Signals } = {};
  const dependencies = {
    runner,
    interruption,
    exists: (path: string) => path.endsWith('example.ts'),
    workspaces: () => [],
    fixtureSpecs: () => new Map(),
    scriptTests: () => new Map(),
    testPaths: () => [],
    readText: () => '',
    writeSelection: () => 'digest',
    log: () => {},
    execute: async () => {
      count++;
      if (count !== interruptAt) return 0;
      return executeStep(
        ['sh', '-c', `trap 'exit 0' TERM INT; sleep 600 & echo $! > ${file}; wait`],
        root,
        false,
      );
    },
  };
  try {
    const first = runChecks(root, { base: 'origin/main', json: true, dryRun: false }, dependencies);
    let firstFinished = false;
    void first.then(() => {
      firstFinished = true;
    });
    const firstPid = await grandchildPid(file, () => firstFinished);
    interruption.signal = 'SIGINT';
    const firstInterruptCode = await interruptActiveStep('SIGINT', () => {});
    const firstResult = await first;
    await waitUntil(() => !alive(firstPid));
    const firstCount = count;
    await rm(file);
    count = 0;
    interruptAt = 3;
    delete interruption.signal;
    const checks = runChecks(
      root,
      { base: 'origin/main', json: true, dryRun: false },
      dependencies,
    );
    let checksFinished = false;
    void checks.then(() => {
      checksFinished = true;
    });
    const pid = await grandchildPid(file, () => checksFinished);
    interruption.signal = 'SIGTERM';
    const lastInterruptCode = await interruptActiveStep('SIGTERM', () => {});
    const result = await checks;
    await waitUntil(() => !alive(pid));
    const lastCount = count;
    const interruptedLookup = await run(['--saved-result', '--head', head], {}, root);
    const next = await runChecks(
      root,
      { base: 'origin/main', json: true, dryRun: false },
      { ...dependencies, interruption: {}, execute: () => 0 },
    );
    const passingLookup = await run(['--saved-result', '--head', head], {}, root);
    return {
      firstInterruptCode,
      firstResult,
      firstCount,
      lastInterruptCode,
      result,
      lastCount,
      interruptedLookup,
      next,
      passingLookup,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
})();

describe('a focused-checks step runs in a process group', () => {
  test('the hang guard ends the step and the grandchild it started', () => {
    expect(hangResult).toEqual({ hung: true });
    expect(alive(hangPid)).toBe(false);
  });

  test('a step that exits leaves no grandchild behind', () => {
    expect(exitCode).toBe(0);
    expect(alive(exitPid)).toBe(false);
  });

  test('an interruption names the step, ends its group and takes the signal exit code', () => {
    expect(interruptCode).toBe(143);
    expect(interruptLines).toEqual(['focused-checks: interrupted by SIGTERM during step tests']);
    expect(interruptResult).toMatchObject({ signal: 'SIGTERM' });
    expect(alive(interruptPid)).toBe(false);
  });

  test('a child trapping TERM cannot turn an interruption into a success', () => {
    expect(trappedCode).toBe(143);
    expect(trappedResult).toEqual({ signal: 'SIGTERM' });
    expect(alive(trappedPid)).toBe(false);
  });

  test('an interrupted last step is saved as failed and a later invocation can pass', () => {
    expect(savedInterruption.firstInterruptCode).toBe(130);
    expect(savedInterruption.firstResult.code).toBe(3);
    expect(savedInterruption.firstCount).toBe(1);
    expect(JSON.parse(savedInterruption.firstResult.output).steps[0]).toMatchObject({
      signal: 'SIGINT',
      exitCode: null,
    });
    expect(savedInterruption.lastInterruptCode).toBe(143);
    expect(savedInterruption.result.code).toBe(3);
    expect(savedInterruption.lastCount).toBe(3);
    expect(JSON.parse(savedInterruption.result.output).steps.at(-1)).toMatchObject({
      signal: 'SIGTERM',
      exitCode: null,
    });
    expect(savedInterruption.interruptedLookup.code).toBe(1);
    expect(savedInterruption.next.code).toBe(0);
    expect(savedInterruption.passingLookup.code).toBe(0);
  });
});
