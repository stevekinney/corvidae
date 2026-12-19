import { buildBrowser } from '@lostgradient/testing';
import { mkdirSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { rootScriptEnvironment } from '../../../../../scripts/environment-configuration.ts';
import { runBunTest, type RunBunTestOptions } from '../../../../../scripts/run-bun-test.ts';
import { environmentConfiguration } from '../environment-configuration.ts';

/** The fixtures workspace: the directory the curated test runs from and reports under. */
const workspaceDirectory = resolve(import.meta.dirname, '..');
const fixtureDirectory = join(workspaceDirectory, 'fixtures', 'curated-highlighter');

/**
 * The `bun test` arguments for one build of the curated fixture, and the JUnit report they write.
 * The report lands in `test-output/junit/` of the fixtures workspace, where the pull request's
 * evidence collection reads it, and the test file is named relative to that workspace, so the
 * receipt lists it on its repository path, `components/examples/browser/fixture-support/fixtures/...`. The root
 * workspace's duration check never reads this directory: the test launches Chromium and is no
 * fast-lane test. Each build has a report of its own (COR-2969).
 */
export function curatedVerificationArguments(development: boolean): {
  readonly bunTestArguments: string[];
  readonly reportPath: string;
} {
  const reportPath = join(
    workspaceDirectory,
    'test-output',
    'junit',
    `curated-highlighter-${development ? 'development' : 'production'}.xml`,
  );
  return {
    reportPath,
    bunTestArguments: [
      relative(workspaceDirectory, join(fixtureDirectory, 'artifacts.test.ts')),
      '--reporter=junit',
      `--reporter-outfile=${reportPath}`,
    ],
  };
}

/** What a verification does that a test of it replaces. */
export interface CuratedVerificationSteps {
  readonly build: (outputDirectory: string, development: boolean) => Promise<void>;
  readonly runTest: (options: RunBunTestOptions) => Promise<number>;
}

/**
 * Builds the curated fixture in development and in production and runs its test against each. A
 * build whose test fails ends the run with an error, so the lane is red and no receipt reports
 * the development build's pass as the whole check; both reports are removed first, so a report
 * from an earlier run never stands in for a build that did not run this time.
 */
export async function verifyCuratedBuild(
  steps: CuratedVerificationSteps = {
    build: async (outdir, development) => {
      await buildBrowser({
        entrypoints: [resolve(fixtureDirectory, 'index.html')],
        outdir,
        development,
      });
    },
    runTest: runBunTest,
  },
): Promise<void> {
  for (const development of [true, false])
    rmSync(curatedVerificationArguments(development).reportPath, { force: true });
  for (const development of [true, false]) {
    const outputDirectory = await mkdtemp(
      join(environmentConfiguration().tmpdir ?? '/tmp', 'corvidae-curated-highlighter-'),
    );
    const { bunTestArguments, reportPath } = curatedVerificationArguments(development);
    // Bun writes a report where it is told to but makes no directory for it.
    mkdirSync(join(reportPath, '..'), { recursive: true });
    try {
      await steps.build(outputDirectory, development);
      const verification = await steps.runTest({
        bunTestArguments,
        cwd: workspaceDirectory,
        environment: {
          ...rootScriptEnvironment(),
          CURATED_HIGHLIGHTER_OUTPUT_DIRECTORY: outputDirectory,
        },
      });
      if (verification !== 0)
        throw new Error(`Curated fixture verification failed (development: ${development}).`);
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) await verifyCuratedBuild();
