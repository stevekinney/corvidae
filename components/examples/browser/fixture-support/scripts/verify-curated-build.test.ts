import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { rejectionOf } from '@lostgradient/testing';

import type { RunBunTestOptions } from '../../../../../scripts/run-bun-test.ts';
import { curatedVerificationArguments, verifyCuratedBuild } from './verify-curated-build.ts';

// COR-2969: the pull request's evidence collection reads `test-output/junit/*.xml` under a
// workspace, and the file each test case names is relative to that workspace.
const workspace = resolve(import.meta.dirname, '..', '..');
const development = curatedVerificationArguments(true);
const production = curatedVerificationArguments(false);

afterEach(() => {
  for (const { reportPath } of [development, production]) rmSync(reportPath, { force: true });
});

test('each build writes its own report under the fixtures workspace, naming the test relative to it', () => {
  expect(development.reportPath).toBe(
    join(workspace, 'test-output', 'junit', 'curated-highlighter-development.xml'),
  );
  expect(production.reportPath).toBe(
    join(workspace, 'test-output', 'junit', 'curated-highlighter-production.xml'),
  );
  for (const { bunTestArguments, reportPath } of [development, production]) {
    expect(bunTestArguments).toEqual([
      'fixtures/curated-highlighter/artifacts.test.ts',
      '--reporter=junit',
      `--reporter-outfile=${reportPath}`,
    ]);
  }
});

test('runs the test for the development build and the production build, from the workspace', async () => {
  const runs: { development: boolean; options: RunBunTestOptions }[] = [];
  let building = true;
  await verifyCuratedBuild({
    build: async (_directory, isDevelopment) => {
      building = isDevelopment;
    },
    runTest: async (options) => {
      runs.push({ development: building, options });
      return 0;
    },
  });
  expect(runs.map((run) => run.development)).toEqual([true, false]);
  expect(runs.map((run) => run.options.bunTestArguments)).toEqual([
    development.bunTestArguments,
    production.bunTestArguments,
  ]);
  for (const { options } of runs) expect(options.cwd).toBe(workspace);
});

test('fails the run, and leaves no production report, when the development build fails', async () => {
  mkdirSync(join(production.reportPath, '..'), { recursive: true });
  writeFileSync(production.reportPath, '<testsuites />');
  let runCount = 0;
  const rejection = await rejectionOf(
    verifyCuratedBuild({
      build: async () => {},
      runTest: async () => {
        runCount += 1;
        return 1;
      },
    }),
  );
  expect(String(rejection)).toContain('(development: true)');
  expect(runCount).toBe(1);
  expect(existsSync(production.reportPath)).toBe(false);
});

test('fails the run when the production build fails after the development build passed', async () => {
  let runCount = 0;
  const rejection = await rejectionOf(
    verifyCuratedBuild({
      build: async () => {},
      runTest: async () => {
        runCount += 1;
        return runCount === 1 ? 0 : 1;
      },
    }),
  );
  expect(String(rejection)).toContain('(development: false)');
});
