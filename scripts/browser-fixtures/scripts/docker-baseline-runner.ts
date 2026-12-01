/**
 * Shared host-side machinery for the two Docker entry points
 * (`update-snapshots-docker.ts`), COR-1512.
 *
 * Rewritten from cinder's mount-based wrapper for isolation: the exact commit
 * enters the container as a `git archive` on stdin, the host checkout and its
 * `node_modules` are never mounted, and the only mount is an empty output
 * directory the container copies its results into. See
 * `scripts/browser-fixtures/visual-baselines.md`.
 */
import { parseComponentScopeValue } from '@lostgradient/testing';
import { rmSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { constants, cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

import { environmentConfiguration } from '../environment-configuration.ts';
import {
  BROWSER_FIXTURES_ROOT,
  LINUX_BASELINE_DIRECTORY,
  PROVENANCE_FILE_NAME,
  REPOSITORY_ROOT,
  REQUIRED_BASELINE_ARCHITECTURE,
  writeBaselineProvenance,
  type BaselineProvenance,
  type RepositoryPins,
} from './baseline-provenance.ts';
import {
  CAPTURE_PLAYWRIGHT_CONFIG,
  CAPTURE_PLAYWRIGHT_CONFIGURATION,
  FIXTURE_RASTERIZATION_FLAG,
  FIXTURE_RASTERIZATION_RECEIPT,
  HISTORICAL_CAPTURE_HELPER,
  SCREENSHOT_HELPER_PATH,
} from './historical-capture.ts';

export const DOCKER_PLATFORM = `linux/${REQUIRED_BASELINE_ARCHITECTURE}`;
const DOCKERFILE_RELATIVE_PATH = relative(
  REPOSITORY_ROOT,
  resolve(BROWSER_FIXTURES_ROOT, 'Dockerfile'),
);

/** Locate the renderer Dockerfile in the source checkout. */
export function dockerfilePath(root = REPOSITORY_ROOT): string {
  return resolve(root, DOCKERFILE_RELATIVE_PATH);
}

/**
 * Add the native compiler prerequisites from the trusted renderer wrapper after
 * an archived renderer Dockerfile. The archive remains the source of the
 * renderer base, pins, and authenticity environment; this layer only makes
 * lockfile-native dependencies buildable before the archived `bun install`.
 */
export function dockerfileWithNativeBuildTools(archivedDockerfile: string): string {
  return `${archivedDockerfile.trimEnd()}\n\n# Trusted renderer wrapper: native Bun dependencies need these before install.\nUSER root\nRUN apt-get update \\\n+    && apt-get install -y --no-install-recommends build-essential python3 \\\n+    && rm -rf /var/lib/apt/lists/*\n`;
}

// ---------------------------------------------------------------------------
// Host load record
// ---------------------------------------------------------------------------

/**
 * The 1-minute load average and logical CPU count at a moment of a run. Host
 * load never blocks a run; it is recorded with each run, in the output and the
 * review report, so a behavioural timeout can be read against the load it ran
 * under (COR-1512).
 */
export type HostLoadReading = { oneMinuteLoad: number; logicalCpus: number };

export function readHostLoad(
  read: () => number[] = loadavg,
  logicalCpus: number = cpus().length,
): HostLoadReading {
  return { oneMinuteLoad: read()[0] ?? 0, logicalCpus };
}

export function describeHostLoad(reading: HostLoadReading): string {
  return `1-minute load ${reading.oneMinuteLoad.toFixed(2)} on ${reading.logicalCpus} logical CPUs`;
}

// ---------------------------------------------------------------------------
// Docker commands
// ---------------------------------------------------------------------------

export type DockerRunner = (
  dockerArguments: readonly string[],
  options?: { stdin?: string },
) => Promise<number>;

/** Run `docker` (or a stub binary in tests) with inherited output. */
export function createDockerRunner(binary = 'docker'): DockerRunner {
  return async (dockerArguments, options = {}) => {
    const child = Bun.spawn([binary, ...dockerArguments], {
      cwd: REPOSITORY_ROOT,
      stdin: options.stdin === undefined ? 'ignore' : Bun.file(options.stdin),
      stdout: 'inherit',
      stderr: 'inherit',
    });
    return child.exited;
  };
}

/** Docker's daemon architecture, normalized to Node's `process.arch` names. */
export function normalizeDockerArchitecture(architecture: string): string {
  const normalized = architecture.trim().toLowerCase();
  if (normalized === 'aarch64' || normalized === 'arm64') return 'arm64';
  if (normalized === 'x86_64' || normalized === 'amd64') return 'x64';
  return normalized;
}

export function readDockerArchitecture(): string | undefined {
  const result = Bun.spawnSync(['docker', 'info', '--format', '{{.Architecture}}']);
  if (result.exitCode !== 0) return undefined;
  const architecture = normalizeDockerArchitecture(result.stdout.toString());
  return architecture.length > 0 ? architecture : undefined;
}

/**
 * The processors a renderer container may use, limited with `--cpus`.
 */
export const CONTAINER_CPUS = 4;

/** The Docker VM's processor count, which bounds `--cpus`; undefined when Docker cannot say. */
export function readDockerCpuCount(): number | undefined {
  const result = Bun.spawnSync(['docker', 'info', '--format', '{{.NCPU}}']);
  if (result.exitCode !== 0) return undefined;
  const count = Number(result.stdout.toString().trim());
  return Number.isInteger(count) && count > 0 ? count : undefined;
}

/** The renderer is native arm64; an emulated daemon would render, and time out, differently. */
export function dockerArchitectureProblem(architecture: string | undefined): string | undefined {
  if (architecture === REQUIRED_BASELINE_ARCHITECTURE) return undefined;
  return `Refusing to start: the Docker daemon is ${architecture ?? '<unavailable>'}, but the baseline renderer is native ${REQUIRED_BASELINE_ARCHITECTURE} (COR-1512). Emulation renders different pixels and times out behavioural specs.`;
}

/** `docker build` arguments; the Dockerfile is the whole context, read from stdin. */
export function dockerBuildArguments(pins: RepositoryPins, imageTag: string): string[] {
  return [
    'build',
    '--platform',
    DOCKER_PLATFORM,
    '--build-arg',
    `PLAYWRIGHT_VERSION=${pins.playwrightVersion}`,
    '--build-arg',
    `BUN_VERSION=${pins.bunVersion}`,
    '--tag',
    imageTag,
    '-',
  ];
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export type ContainerMode = 'update' | 'capture';

export const CAPTURE_DIRECTORY_NAME = 'capture';
export const EXPECTED_CAPTURE_IMAGES = 'expected-images.txt';

export const PLAYWRIGHT_REPORTERS = '--reporter=line,json';

/** Playwright test-list entries for baselines captured outside the fixture sweep. */
const interactionScreenshots = new Map<string, string[]>([
  [
    'mega-menu',
    [
      'mega-menu.playwright.ts > nested submenu keyboard navigation enters, traverses, and exits',
      'mega-menu.playwright.ts > Accessibility shortcut alternatives wrap without overflowing',
    ],
  ],
  [
    'popover',
    [
      'overlay-positioning.playwright.ts > popover anchors inside transformed and scrolled preview shells',
    ],
  ],
  [
    'tooltip',
    [
      'overlay-positioning.playwright.ts > tooltip anchors inside transformed and scrolled preview shells',
    ],
  ],
]);

/** Share the screenshot selection with the archived Playwright process via its output mount. */
function writeScreenshotTestList(
  rawScope: string | undefined,
  outputDirectory: string,
): string | undefined {
  const slugs = parseComponentScopeValue(rawScope);
  if (slugs.length === 0) return undefined;
  // The sweep already validates the component names and registers only their matrix cases.
  const entries = [
    'components-sweep.playwright.ts',
    ...slugs.flatMap((slug) => interactionScreenshots.get(slug) ?? []),
  ];
  const filename = 'component-screenshots.txt';
  writeFileSync(join(outputDirectory, filename), entries.join('\n'));
  return join('/out', filename);
}

/** Playwright accepts one --test-list. Resolve a caller's list in the archived tree before intersecting it with the component list. */
function intersectTestLists(extraArguments: readonly string[], screenshotList: string): string {
  const index = extraArguments.findLastIndex(
    (arg) => arg === '--test-list' || arg.startsWith('--test-list='),
  );
  const option = extraArguments[index];
  if (option === undefined) return '';
  const requested =
    option === '--test-list' ? extraArguments[index + 1] : option.slice('--test-list='.length);
  if (!requested || requested.startsWith('--')) throw new Error('--test-list needs a file.');
  const list =
    'bun --bun playwright test --config scripts/browser-fixtures/playwright.config.ts --list --reporter=list --pass-with-no-tests --test-list';
  // Let Playwright interpret suite prefixes, project names and source locations in both lists.
  // The list reporter emits one reusable description per test, separated by ›.
  return [
    `${list} ${shellQuote(requested)} > /tmp/requested-tests`,
    `${list} ${shellQuote(screenshotList)} > /tmp/screenshot-tests`,
    "sed -n '/ › /p' /tmp/requested-tests | LC_ALL=C sort -u > /tmp/requested-sorted",
    "sed -n '/ › /p' /tmp/screenshot-tests | LC_ALL=C sort -u > /tmp/screenshot-sorted",
    `LC_ALL=C comm -12 /tmp/requested-sorted /tmp/screenshot-sorted > ${shellQuote(screenshotList)}`,
  ]
    .map((command) => ` && ${command}`)
    .join('');
}

/**
 * The command the container runs. It unpacks the archived commit from stdin,
 * installs from the lockfile, generates the fixture inputs, runs the suite, and copies results into `/out`
 * owned by the host user. The suite's exit status is captured before the copy
 * and returned verbatim, so a red suite never exits 0.
 */
export function containerCommand(
  mode: ContainerMode,
  extraArguments: readonly string[],
  selection?: {
    componentScope: string | undefined;
    outputDirectory: string;
    historicalCapture?: boolean;
  },
): string {
  const script = 'test:browser:update';
  // The JSON reporter writes to PLAYWRIGHT_JSON_OUTPUT_FILE (/out/results.json) so the
  // host can name each failure and tell screenshot failures from behavioural ones.
  const screenshotList =
    selection && writeScreenshotTestList(selection.componentScope, selection.outputDirectory);
  const selectionArguments = screenshotList ? ['--test-list', screenshotList] : [];
  const intersection = screenshotList ? intersectTestLists(extraArguments, screenshotList) : '';
  // Sharding a named selection can legitimately assign no tests to this container.
  const emptySelection = mode === 'capture' && screenshotList ? ['--pass-with-no-tests'] : [];
  const captureConfiguration = mode === 'capture' ? [`--config=${CAPTURE_PLAYWRIGHT_CONFIG}`] : [];
  const forwarded = ` -- ${[PLAYWRIGHT_REPORTERS, ...extraArguments, ...selectionArguments, ...emptySelection, ...captureConfiguration].map(shellQuote).join(' ')}`;
  // `--update-snapshots=all` does not rewrite a baseline that already matches within
  // tolerance, so an update first removes every Linux baseline: each one a test uses is
  // then written fresh, and a committed baseline nothing writes is a true orphan.
  const wipe =
    mode === 'update' ? ` && find ${LINUX_BASELINE_DIRECTORY} -name '*.png' -delete` : '';
  const prepareFixtures =
    'bun run --filter @lostgradient/cinder metadata && bun scripts/browser-fixtures/scripts/prepare-manifest.ts';
  const capture = mode === 'capture';
  const checkNativeBuildTools = capture
    ? 'command -v make && command -v c++ && command -v python3 && '
    : '';
  const captureDirectory = `/out/${CAPTURE_DIRECTORY_NAME}`;
  const checkAuthenticity = shellQuote(
    "import { checkDockerAuthenticity, collectAuthenticityEvidence, formatFailures } from './scripts/browser-fixtures/scripts/docker-authenticity.ts'; const result = checkDockerAuthenticity(collectAuthenticityEvidence()); if (!result.ok) { console.error(formatFailures(result.failures)); process.exitCode = 1; }",
  );
  const installCaptureHelper = selection?.historicalCapture
    ? ` && cp /out/${HISTORICAL_CAPTURE_HELPER} ${SCREENSHOT_HELPER_PATH} && rm /out/${HISTORICAL_CAPTURE_HELPER}`
    : '';
  const expectedImages = `find . -type f -name '*.png' > /out/${EXPECTED_CAPTURE_IMAGES}`;
  const setupCaptureConfiguration = `test ! -e ${CAPTURE_PLAYWRIGHT_CONFIG} && printf '%s' ${shellQuote(CAPTURE_PLAYWRIGHT_CONFIGURATION)} > ${CAPTURE_PLAYWRIGHT_CONFIG} && printf '%s' ${FIXTURE_RASTERIZATION_FLAG} > /out/${FIXTURE_RASTERIZATION_RECEIPT}`;
  const runSuite = capture
    ? `bun -e ${checkAuthenticity}${installCaptureHelper} && ${setupCaptureConfiguration} && (cd ${LINUX_BASELINE_DIRECTORY} && ${expectedImages}) && mkdir -p ${captureDirectory} && CINDER_VISUAL_DIFF=capture CINDER_VISUAL_CAPTURE_DIRECTORY=${captureDirectory} bun run test:browser${forwarded}`
    : `touch /tmp/baseline-marker && bun run ${script}${forwarded}`;
  return [
    `mkdir -p /work && cd /work && tar -x && ${checkNativeBuildTools}bun install --frozen-lockfile && ${prepareFixtures}${intersection}${wipe} && ${runSuite}`,
    'status=$?',
    ...(capture
      ? []
      : [
          `find ${LINUX_BASELINE_DIRECTORY} -name '*.png' -newer /tmp/baseline-marker > /out/regenerated.txt 2>/dev/null`,
          `mkdir -p /out/linux && cp -R ${LINUX_BASELINE_DIRECTORY}/. /out/linux/ 2>/dev/null`,
        ]),
    'if [ -d scripts/browser-fixtures/test-results ]; then cp -R scripts/browser-fixtures/test-results /out/test-results; fi',
    'cp scripts/browser-fixtures/.playwright/manifest.json /out/manifest.json 2>/dev/null',
    'chown -R "$BASELINE_HOST_UID:$BASELINE_HOST_GID" /out 2>/dev/null',
    'exit $status',
  ].join('; ');
}

export type DockerRunOptions = {
  containerName: string;
  /** The processors the container may use, as `--cpus`; unlimited when absent. */
  cpus?: number;
  imageTag: string;
  outputDirectory: string;
  command: string;
  environment: Readonly<Record<string, string | undefined>>;
};

export function dockerRunArguments(options: DockerRunOptions): string[] {
  const dockerArguments = [
    'run',
    '--interactive',
    '--rm',
    '--init',
    '--name',
    options.containerName,
    '--platform',
    DOCKER_PLATFORM,
  ];
  if (options.cpus !== undefined) dockerArguments.push('--cpus', String(options.cpus));
  for (const [name, value] of Object.entries(options.environment)) {
    if (value !== undefined && value.length > 0) dockerArguments.push('--env', `${name}=${value}`);
  }
  dockerArguments.push(
    '--volume',
    `${options.outputDirectory}:/out`,
    options.imageTag,
    options.command,
  );
  return dockerArguments;
}

export function hostOwnershipEnvironment(
  processHandle: Pick<typeof process, 'getuid' | 'getgid'> = process,
): Record<string, string> {
  if (typeof processHandle.getuid !== 'function' || typeof processHandle.getgid !== 'function') {
    return {};
  }
  return {
    BASELINE_HOST_UID: String(processHandle.getuid()),
    BASELINE_HOST_GID: String(processHandle.getgid()),
  };
}

// ---------------------------------------------------------------------------
// Termination
// ---------------------------------------------------------------------------

export type TerminationDependencies = {
  docker: DockerRunner;
  waitForRunExit: () => Promise<number>;
};

/**
 * On SIGINT or SIGTERM, kill the named container, wait for `docker run` to
 * exit, and return the conventional `128 + signal` status (130 or 143).
 */
export async function terminateContainer(
  signal: 'SIGINT' | 'SIGTERM',
  containerName: string,
  dependencies: TerminationDependencies,
): Promise<number> {
  await dependencies.docker(['kill', containerName]);
  await dependencies.waitForRunExit();
  return 128 + constants.signals[signal];
}

/**
 * Run a container. If this process receives SIGINT or SIGTERM meanwhile, kill
 * the container and return `128 + signal`, so the caller exits without
 * applying anything from an interrupted run.
 */
export async function runContainerWithCleanup(
  docker: DockerRunner,
  runArguments: readonly string[],
  containerName: string,
  stdinPath: string,
  signals: Pick<NodeJS.Process, 'once' | 'off'> = process,
): Promise<number> {
  const run = docker(runArguments, { stdin: stdinPath });
  let termination: Promise<number> | undefined;
  const handle = (signal: 'SIGINT' | 'SIGTERM') => {
    termination ??= terminateContainer(signal, containerName, {
      docker,
      waitForRunExit: () => run,
    });
  };
  const onInterrupt = () => handle('SIGINT');
  const onTerminate = () => handle('SIGTERM');
  signals.once('SIGINT', onInterrupt);
  signals.once('SIGTERM', onTerminate);
  try {
    const exitCode = await run;
    return termination === undefined ? exitCode : await termination;
  } finally {
    signals.off('SIGINT', onInterrupt);
    signals.off('SIGTERM', onTerminate);
  }
}

// ---------------------------------------------------------------------------
// Source archive and workspace
// ---------------------------------------------------------------------------

export function resolveCommit(reference: string, root = REPOSITORY_ROOT): string {
  const result = Bun.spawnSync(['git', 'rev-parse', '--verify', `${reference}^{commit}`], {
    cwd: root,
  });
  if (result.exitCode !== 0) {
    throw new Error(`Cannot resolve ${reference} to a commit: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString().trim();
}

/** Write `git archive <sha>` (optionally limited to paths) to a tar file. */
export function archiveCommit(
  sha: string,
  tarPath: string,
  paths: readonly string[] = [],
  root = REPOSITORY_ROOT,
): void {
  const result = Bun.spawnSync(
    ['git', 'archive', '--format=tar', `--output=${tarPath}`, sha, ...paths],
    { cwd: root },
  );
  if (result.exitCode !== 0) {
    throw new Error(`git archive ${sha} failed: ${result.stderr.toString().trim()}`);
  }
}

export function extractArchive(tarPath: string, destination: string): void {
  const result = Bun.spawnSync(['tar', '-x', '-f', tarPath, '-C', destination]);
  if (result.exitCode !== 0) {
    throw new Error(`Extracting ${tarPath} failed: ${result.stderr.toString().trim()}`);
  }
}

/**
 * Extract `git archive <sha>` (limited to paths) into `destination` by way of `tarPath`, then
 * delete the tar file whether or not extraction succeeded. The run directory that holds it is kept
 * for review, and the archive is only an input.
 */
export function extractCommitArchive(
  sha: string,
  tarPath: string,
  paths: readonly string[],
  destination: string,
): void {
  try {
    archiveCommit(sha, tarPath, paths);
    extractArchive(tarPath, destination);
  } finally {
    rmSync(tarPath, { force: true });
  }
}

export async function createRunDirectory(prefix: string): Promise<string> {
  return mkdtemp(join(environmentConfiguration().tmpdir ?? tmpdir(), prefix));
}

export function containerNameForRun(now: number = Date.now(), pid: number = process.pid): string {
  return `corvidae-baselines-${now}-${pid}`;
}

/**
 * Copy the refreshed baselines into the host tree, write `provenance`, and delete the
 * orphans the caller names (committed baselines no test regenerated). The caller decides
 * the provenance: a full run's own record, or the working tree's full-run record with a
 * scoped run's component renders merged in (COR-1574). Nothing else is touched.
 */
export async function applyBaselines(
  sourceDirectory: string,
  targetDirectory: string,
  relativePaths: readonly string[],
  deletions: readonly string[],
  provenance: BaselineProvenance,
): Promise<void> {
  for (const path of relativePaths) {
    const target = join(targetDirectory, path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(sourceDirectory, path), target);
  }
  await writeBaselineProvenance(join(targetDirectory, PROVENANCE_FILE_NAME), provenance);
  for (const path of deletions) await rm(join(targetDirectory, path), { force: true });
}

/** Split the wrapper's own flags from the arguments forwarded to Playwright. */
export function parseWrapperArguments(dockerArguments: readonly string[]): {
  source: string;
  acceptBehaviouralFailures: boolean;
  forwarded: string[];
} {
  let source = 'HEAD';
  let acceptBehaviouralFailures = false;
  const forwarded: string[] = [];
  for (let index = 0; index < dockerArguments.length; index += 1) {
    const argument = dockerArguments[index] ?? '';
    if (argument === '--accept-behavioural-failures') acceptBehaviouralFailures = true;
    else if (argument === '--source') {
      const value = dockerArguments[index + 1];
      if (value === undefined) throw new Error('--source needs a commit reference.');
      source = value;
      index += 1;
    } else if (argument.startsWith('--source=')) source = argument.slice('--source='.length);
    else forwarded.push(argument);
  }
  return { source, acceptBehaviouralFailures, forwarded };
}
