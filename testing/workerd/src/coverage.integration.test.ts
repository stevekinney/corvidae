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
  const [, , exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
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

describe('coverage collected by runSuiteInWorkerd', () => {
  test('writes one LCOV file with hits for the called function and zero for the other', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workerd-testing-coverage-'));
    try {
      expect(await runHost(environmentWith(directory))).toBe(0);
      const hostFile = fixture('coverage.workerd-host.ts');
      const name = coverageFileName(hostFile, process.cwd());
      expect(name.endsWith('fixtures__coverage.workerd-host.ts.lcov.info')).toBe(true);
      expect(name).not.toContain('/');
      expect(await readdir(directory)).toEqual([name]);
      const records = parseLcov(await readFile(join(directory, name), 'utf8'));

      const subject = [...records].find(([path]) => path.endsWith('fixtures/coverage-subject.ts'));
      expect(subject).toBeDefined();
      const lines = subject![1];
      // Lines 2 and 3 are the called function's body; lines 7 and 8, the other function's.
      expect(lines.get(2)).toBeGreaterThan(0);
      expect(lines.get(3)).toBeGreaterThan(0);
      expect(lines.get(7)).toBe(0);
      expect(lines.get(8)).toBe(0);

      // The runner's own modules and dependencies are left out.
      for (const path of records.keys()) {
        expect(path).not.toContain('node_modules');
        expect(path).not.toContain('in-isolate');
        expect(path).not.toContain(':');
        expect(await Bun.file(join(process.cwd(), path)).exists()).toBe(true);
        expect(path.endsWith('src/runtime.ts')).toBe(false);
      }
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  test('a relative directory is relative to the working directory', async () => {
    const directory = await mkdtemp(join(process.cwd(), 'coverage-relative-'));
    try {
      const relativeName = directory.slice(process.cwd().length + 1);
      expect(await runHost(environmentWith(relativeName))).toBe(0);
      expect(await readdir(directory)).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  test('without the variable no file is written', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workerd-testing-coverage-'));
    try {
      // The child's temporary directory is the one under watch, and the variable is absent.
      expect(coverageDirectory(undefined, process.cwd())).toBeUndefined();
      expect(coverageDirectory('', process.cwd())).toBeUndefined();
      expect(await runHost({ ...environmentWith(undefined), TMPDIR: directory })).toBe(0);
      // Miniflare keeps its own scratch directory in TMPDIR; no coverage file may appear.
      expect((await readdir(directory)).filter((name) => name.endsWith('.lcov.info'))).toEqual([]);
      expect(await readdir(join(process.cwd(), 'src', 'fixtures'))).not.toContain(
        coverageFileName(fixture('coverage.workerd-host.ts'), process.cwd()),
      );
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
