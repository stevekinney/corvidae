import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';

import {
  COVERAGE_VARIABLE,
  coverageDirectory,
  coverageFileName,
  openInspector,
  readBestEffortCoverage,
} from './coverage.ts';
import { bundleWorker, MAIN_WORKER_NAME, startBundledWorker } from './workerd.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;

describe('the workerd inspector probe', () => {
  test('best-effort coverage lists the called function and refuses precise coverage', async () => {
    const entry = fixture('coverage-probe-worker.ts');
    const worker = startBundledWorker({ inspector: true }, entry, await bundleWorker(entry));
    try {
      const response = await worker.dispatchFetch('https://coverage.invalid/');
      expect(await response.text()).toBe('called');
      const inspectorUrl = await worker.getInspectorUrl!();
      const scripts = await readBestEffortCoverage(inspectorUrl, MAIN_WORKER_NAME);
      const functions = scripts.flatMap((script) => script.functions);
      const called = functions.find(({ functionName }) => functionName === 'calledByProbe');
      expect(called?.ranges[0]?.count).toBeGreaterThan(0);
      const never = functions.find(({ functionName }) => functionName === 'neverCalledByProbe');
      expect(never?.ranges[0]?.count).toBe(0);

      // workerd refuses precise coverage. When a workerd release starts to allow it, this fails:
      // upgrade the collector to Profiler.takePreciseCoverage.
      const inspector = await openInspector(inspectorUrl, `core:user:${MAIN_WORKER_NAME}`);
      try {
        const refusal = await inspector
          .send('Profiler.startPreciseCoverage', { callCount: true })
          .then(
            () => undefined,
            (thrown: unknown) => thrown as Error,
          );
        expect(refusal?.message).toContain('Profiler is not enabled');
      } finally {
        inspector.close();
      }
    } finally {
      await worker.dispose();
    }
  });

  test('a worker started without the option has no inspector', async () => {
    const entry = fixture('coverage-probe-worker.ts');
    const worker = startBundledWorker({}, entry, await bundleWorker(entry));
    try {
      expect(worker.getInspectorUrl).toBeUndefined();
    } finally {
      await worker.dispose();
    }
  });
});

async function runHost(environment: Record<string, string | undefined>): Promise<number> {
  const child = spawnWithHangGuard(
    [process.execPath, 'test', fixture('coverage.workerd-host.ts')],
    {
      stdout: 'pipe',
      stderr: 'pipe',
      env: environment,
    },
  );
  const [out, err, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`The host failed with ${exitCode}: ${out}\n${err}`);
  return exitCode;
}

/** The environment of this process, with the coverage variable set to `value` or removed. */
function environmentWith(value: string | undefined): Record<string, string | undefined> {
  const { [COVERAGE_VARIABLE]: _inherited, ...rest } = process.env;
  return value === undefined ? rest : { ...rest, [COVERAGE_VARIABLE]: value };
}

type Records = Map<string, Map<number, number>>;

function parseLcov(text: string): Records {
  const records: Records = new Map();
  let current: Map<number, number> | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) {
      current = new Map();
      records.set(line.slice(3), current);
    } else if (line.startsWith('DA:') && current !== undefined) {
      const [number, hits] = line.slice(3).split(',').map(Number);
      current.set(number!, hits!);
    }
  }
  return records;
}

// A child `bun test` is the behavior under test, so each run is at module scope.
const hostFile = fixture('coverage.workerd-host.ts');
const expectedName = coverageFileName(hostFile, process.cwd());
const collectedDirectory = await mkdtemp(join(tmpdir(), 'workerd-testing-coverage-'));
const collectedExit = await runHost(environmentWith(collectedDirectory));
const collectedFiles = await readdir(collectedDirectory);
const collected = collectedFiles.includes(expectedName)
  ? parseLcov(await readFile(join(collectedDirectory, expectedName), 'utf8'))
  : new Map();
await rm(collectedDirectory, { recursive: true });

const relativeDirectory = await mkdtemp(join(process.cwd(), 'coverage-relative-'));
const relativeExit = await runHost(
  environmentWith(relativeDirectory.slice(process.cwd().length + 1)),
);
const relativeFiles = await readdir(relativeDirectory);
await rm(relativeDirectory, { recursive: true });

const unsetDirectory = await mkdtemp(join(tmpdir(), 'workerd-testing-coverage-'));
const unsetExit = await runHost({ ...environmentWith(undefined), TMPDIR: unsetDirectory });
const unsetFiles = await readdir(unsetDirectory);
const unsetFixtureFiles = await readdir(join(process.cwd(), 'src', 'fixtures'));
await rm(unsetDirectory, { recursive: true });

describe('coverage collected by runSuiteInWorkerd', () => {
  test('writes one LCOV file with hits for the called function and zero for the other', () => {
    expect(collectedExit).toBe(0);
    expect(expectedName.endsWith('fixtures__coverage.workerd-host.ts.lcov.info')).toBe(true);
    expect(expectedName).not.toContain('/');
    expect(collectedFiles).toEqual([expectedName]);

    const subject = [...collected].find(([path]) => path.endsWith('fixtures/coverage-subject.ts'));
    expect(subject).toBeDefined();
    const lines = subject![1];
    // Lines 2 and 3 are the called function's body; lines 7 and 8, the other function's.
    expect(lines.get(2)).toBeGreaterThan(0);
    expect(lines.get(3)).toBeGreaterThan(0);
    expect(lines.get(7)).toBe(0);
    expect(lines.get(8)).toBe(0);
  });

  test('leaves out dependencies, the runner modules and modules that are not files', async () => {
    expect(collected.size).toBeGreaterThan(0);
    for (const path of collected.keys()) {
      expect(path).not.toContain('node_modules');
      expect(path).not.toContain('in-isolate');
      expect(path).not.toContain(':');
      expect(path.endsWith('src/runtime.ts')).toBe(false);
      expect(await Bun.file(join(process.cwd(), path)).exists()).toBe(true);
    }
  });

  test('a relative directory is relative to the working directory', () => {
    expect(relativeExit).toBe(0);
    expect(relativeFiles).toEqual([expectedName]);
  });

  test('without the variable no file is written', () => {
    expect(coverageDirectory(undefined, process.cwd())).toBeUndefined();
    expect(coverageDirectory('', process.cwd())).toBeUndefined();
    expect(unsetExit).toBe(0);
    // Miniflare keeps its own scratch directory in TMPDIR; no coverage file may appear.
    expect(unsetFiles.filter((name) => name.endsWith('.lcov.info'))).toEqual([]);
    expect(unsetFixtureFiles).not.toContain(expectedName);
  });
});
