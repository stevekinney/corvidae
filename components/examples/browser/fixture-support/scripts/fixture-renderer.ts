import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { parseComponentScopeValue } from '@lostgradient/testing';
import { environmentConfiguration } from '../environment-configuration.ts';
import {
  CONTAINER_CPUS,
  archiveCommit,
  containerCommand,
  containerNameForRun,
  createDockerRunner,
  createRunDirectory,
  describeHostLoad,
  dockerArchitectureProblem,
  dockerBuildArguments,
  dockerRunArguments,
  dockerfilePath,
  dockerfileWithNativeBuildTools,
  hostOwnershipEnvironment,
  readDockerArchitecture,
  readDockerCpuCount,
  readHostLoad,
  resolveCommit,
  runContainerWithCleanup,
  type HostLoadReading,
} from './docker-baseline-runner.ts';
import {
  HISTORICAL_CAPTURE_HELPER,
  SCREENSHOT_HELPER_PATH,
  historicalCaptureHelper,
} from './historical-capture.ts';
import {
  REPOSITORY_ROOT,
  dockerImageTagForPlaywrightVersion,
  readLockedPlaywrightVersion,
  readPinnedBunVersion,
} from './renderer-pins.ts';
import { CONTAINER_RESULTS_PATH } from './suite-results.ts';

function readRendererFile(sha: string, path: string, cwd: string): string {
  const result = Bun.spawnSync(['git', 'show', `${sha}:${path}`], { cwd });
  if (result.exitCode !== 0) {
    throw new Error(
      `Commit ${sha} cannot be rendered: its authoritative fixture renderer requires ${path}.`,
    );
  }
  return result.stdout.toString();
}

/** Select the fixture renderer owned by an archived revision. */
export function fixtureRendererRoot(paths: ReadonlySet<string>, current: string): string {
  if (paths.has(`${current}/Dockerfile`)) return current;
  if (paths.has('testing/browser-fixtures/Dockerfile')) return 'testing/browser-fixtures';
  throw new Error('The archived revision has no fixture renderer Dockerfile.');
}

/** The explicit hosted witness builds only better-sqlite3 from source. */
export function nativeBuildEnvironment(forceNativeBuild: boolean): Record<string, string> {
  return forceNativeBuild ? { npm_config_build_from_source: 'better-sqlite3' } : {};
}

/**
 * Build the renderer image and capture an archived fixture revision, recording host load.
 * The container may use {@link CONTAINER_CPUS} processors, or the Docker VM's count
 * when that is smaller.
 */
export async function startRendererRun(
  dockerArguments: readonly string[],
  sourceDirectory = REPOSITORY_ROOT,
  rawComponentScope = environmentConfiguration().cinderTestComponents,
): Promise<{
  exitCode: number;
  sha: string;
  runDirectory: string;
  /** The `CINDER_TEST_COMPONENTS` scope selected for the capture. */
  componentScope: 'all' | string[];
  hostLoad: { start: HostLoadReading; end: HostLoadReading };
}> {
  const forceNativeBuild = environmentConfiguration().baselineForceNativeBuild === '1';
  const architectureProblem = dockerArchitectureProblem(readDockerArchitecture());
  if (architectureProblem !== undefined) throw new Error(architectureProblem);

  const loadAtStart = readHostLoad();

  const sha = resolveCommit('HEAD', sourceDirectory);
  const readSource = (path: string) => readRendererFile(sha, path, sourceDirectory);
  const currentFixtureRoot = relative(REPOSITORY_ROOT, dockerfilePath()).replace(
    /\/Dockerfile$/,
    '',
  );
  const historicalFixtureRoot = 'testing/browser-fixtures';
  const tree = Bun.spawnSync(
    [
      'git',
      'ls-tree',
      '--name-only',
      sha,
      `${currentFixtureRoot}/Dockerfile`,
      `${historicalFixtureRoot}/Dockerfile`,
    ],
    { cwd: sourceDirectory },
  );
  if (tree.exitCode !== 0) throw new Error(`Could not inspect fixture renderer layout at ${sha}.`);
  const available = new Set(tree.stdout.toString().trim().split('\n'));
  const fixtureRoot = fixtureRendererRoot(available, currentFixtureRoot);
  const dockerfile = readSource(`${fixtureRoot}/Dockerfile`);
  const pins = {
    playwrightVersion: readLockedPlaywrightVersion(readSource('bun.lock')),
    bunVersion: readPinnedBunVersion(readSource('package.json')),
  };
  const screenshotHelper = readSource(SCREENSHOT_HELPER_PATH);
  readSource(`${fixtureRoot}/scripts/docker-authenticity.ts`);
  const historicalHelper = historicalCaptureHelper(screenshotHelper, sha);
  const imageTag = dockerImageTagForPlaywrightVersion(pins.playwrightVersion);
  const docker = createDockerRunner();
  const runDirectory = await createRunDirectory('corvidae-fixture-capture-');
  const archivedDockerfile = join(runDirectory, 'Dockerfile');
  const callerDockerfile = join(runDirectory, 'renderer.Dockerfile');
  writeFileSync(archivedDockerfile, dockerfile);
  writeFileSync(callerDockerfile, dockerfileWithNativeBuildTools(dockerfile));
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  process.stdout.write(
    `Capture renderer provenance: ${JSON.stringify({
      sha,
      ...pins,
      dockerfileSha256: digest(dockerfile),
      screenshotHelper: historicalHelper === undefined ? 'native' : 'historical capture overlay',
      archivedHelperSha256: digest(screenshotHelper),
      captureHelperSha256: digest(historicalHelper ?? screenshotHelper),
    })}\n`,
  );
  process.stdout.write(`Building ${imageTag} (Bun ${pins.bunVersion})...\n`);
  const buildExit = await docker(dockerBuildArguments(pins, imageTag), {
    stdin: callerDockerfile,
  });
  if (buildExit !== 0) throw new Error(`docker build exited ${buildExit}.`);

  const outputDirectory = join(runDirectory, 'out');
  await mkdir(outputDirectory, { recursive: true });
  if (historicalHelper !== undefined) {
    writeFileSync(join(outputDirectory, HISTORICAL_CAPTURE_HELPER), historicalHelper);
  }
  const command = containerCommand(dockerArguments, {
    componentScope: rawComponentScope,
    outputDirectory,
    historicalCapture: historicalHelper !== undefined,
  });
  const sourceArchive = join(runDirectory, 'source.tar');
  archiveCommit(sha, sourceArchive, sourceDirectory);

  const containerName = containerNameForRun();
  process.stdout.write(
    `Capturing fixtures for ${sha} in ${containerName}. Host at start: ${describeHostLoad(loadAtStart)}.\n`,
  );
  // The run directory outlives the run for review, but the source archive is only the container's
  // input, and at about 130 MB it was most of what every kept run directory weighed.
  const exitCode = await runContainerWithCleanup(
    docker,
    dockerRunArguments({
      containerName,
      cpus: Math.min(CONTAINER_CPUS, readDockerCpuCount() ?? CONTAINER_CPUS),
      imageTag,
      outputDirectory,
      command,
      environment: {
        BASELINE_SOURCE_SHA: sha,
        PLAYWRIGHT_JSON_OUTPUT_FILE: CONTAINER_RESULTS_PATH,
        CINDER_TEST_COMPONENTS: rawComponentScope,
        ...nativeBuildEnvironment(forceNativeBuild),
        ...hostOwnershipEnvironment(),
      },
    }),
    containerName,
    sourceArchive,
  ).finally(() => rm(sourceArchive, { force: true }));
  const loadAtEnd = readHostLoad();
  process.stdout.write(
    `Container output: ${outputDirectory}\nHost at end: ${describeHostLoad(loadAtEnd)}.\n`,
  );
  return {
    exitCode,
    sha,
    runDirectory,
    componentScope:
      rawComponentScope === undefined ||
      rawComponentScope.trim() === '' ||
      rawComponentScope === 'all'
        ? 'all'
        : parseComponentScopeValue(rawComponentScope),
    hostLoad: { start: loadAtStart, end: loadAtEnd },
  };
}

export type RendererRun = Awaited<ReturnType<typeof startRendererRun>>;

export type Output = { stdout: (text: string) => void; stderr: (text: string) => void };

export const terminalOutput: Output = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};
