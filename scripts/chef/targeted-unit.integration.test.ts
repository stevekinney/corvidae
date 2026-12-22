import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { runWithHangGuard } from '../../testing/testing/src/hang-guard.ts';
import { rootScriptEnvironment } from '../environment-configuration.ts';
import { TEST_TIMEOUT_ARGUMENT } from '../test-deadlines.ts';

/**
 * `targeted-unit.sh` runs the hosted unit lanes. The tests execute the real script with a stub
 * `bun` first on the path. The stub hands the shared runner (`scripts/bun-test.ts`) to the real
 * Bun, so the runner builds the command it would give `bun test`; the stub records that command,
 * and the working directory it ran in, instead of running any test.
 */

const environment = rootScriptEnvironment();
const repositoryRoot = resolve(import.meta.dir, '..', '..');
const scriptPath = join(repositoryRoot, 'scripts', 'chef', 'targeted-unit.sh');

const stubSource = `#!/usr/bin/env bash
if [ "$1" = test ]; then
  shift
  printf '%s\\n' "$(bun_json test "$PWD" "$@")" >> "$STUB_LOG"
  exit "\${STUB_TEST_EXIT:-0}"
fi
case "$1" in
  -e) exec "$REAL_BUN" "$@" ;;
  *scripts/bun-test.ts) exec "$REAL_BUN" "$@" ;;
esac
printf '%s\\n' "$(bun_json other "$PWD" "$@")" >> "$STUB_LOG"
`;

type Call = { kind: 'test' | 'other'; directory: string; argumentsList: string[] };

const temporaryDirectory = mkdtempSync(join(tmpdir(), 'targeted-unit-'));
const stubDirectory = join(temporaryDirectory, 'bin');

function createStub(): void {
  const helper = `bun_json() { "$REAL_BUN" -e 'console.log(JSON.stringify({kind:process.argv[1],directory:process.argv[2],argumentsList:process.argv.slice(3)}))' "$@"; }\n`;
  mkdirSync(stubDirectory);
  const stubPath = join(stubDirectory, 'bun');
  writeFileSync(stubPath, stubSource.replace('if [ "$1" = test ]', `${helper}if [ "$1" = test ]`));
  chmodSync(stubPath, 0o755);
}

createStub();

afterAll(() => rmSync(temporaryDirectory, { recursive: true, force: true }));

async function runLane(
  lane: { workspace: string; paths: string[]; config?: string },
  testExit = 0,
  classify = false,
): Promise<{ exitCode: number; calls: Call[]; output: string }> {
  const log = join(temporaryDirectory, `log-${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(log, '');
  const result = await runWithHangGuard(['bash', scriptPath, ...(classify ? ['--classify'] : [])], {
    cwd: repositoryRoot,
    env: {
      PATH: `${stubDirectory}:${environment['PATH'] ?? ''}`,
      HOME: environment['HOME'] ?? '',
      REAL_BUN: process.execPath,
      STUB_LOG: log,
      STUB_TEST_EXIT: String(testExit),
      RUNNER_TEMP: temporaryDirectory,
      UNIT_WORKSPACE: lane.workspace,
      UNIT_PATHS: lane.paths.join(' '),
      UNIT_CONFIG: lane.config ?? '',
    },
  });
  const calls = readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Call);
  return { exitCode: result.exitCode ?? -1, calls, output: String(result.stdout) };
}

function testCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.kind === 'test');
}

function expectDeadline(call: Call): void {
  expect(call.argumentsList.filter((argument) => argument.startsWith('--timeout='))).toEqual([
    TEST_TIMEOUT_ARGUMENT,
  ]);
}

const reporterOutput = (argumentsList: string[]) =>
  argumentsList.some((argument) => argument.startsWith('--reporter-outfile='));

// Each lane runs once, here, so the child processes start at module scope (see
// `scripts/check-test-process-spawns.ts`) and the tests below only read what they recorded.
const rootLane = await runLane({ workspace: '.', paths: ['scripts/a.test.ts', 'b'] });
const workspaceLane = await runLane({
  workspace: 'applications/playground',
  paths: ['src/a.test.ts'],
  config: './bunfig.ui.toml',
});
const plainWorkspaceLane = await runLane({
  workspace: 'packages/component-tooling',
  paths: ['x.test.ts'],
});
const serverLanes = await Promise.all(
  ['packages/bureau', 'packages/armorer'].map((workspace) =>
    runLane({ workspace, paths: ['src/'] }),
  ),
);
const bureauSdkLane = await runLane({
  workspace: 'packages/bureau-sdk',
  paths: ['scripts/generate.test.ts'],
});
const hostLane = await runLane({ workspace: 'applications/interborough', paths: ['src/host'] });
const uiLane = await runLane({ workspace: 'applications/interborough', paths: ['src/lib'] });
const fixtureLane = await runLane({
  workspace: '.',
  paths: ['components/examples/browser/fixture-support/scripts/server.test.ts'],
});
const packageFixtureLane = await runLane({
  workspace: 'components/examples',
  paths: ['browser/fixture-support/scripts/server.test.ts'],
});
const ordinaryExamplesLane = await runLane({
  workspace: 'components/examples',
  paths: ['src/components/card/card.test.ts'],
});
const fixtureFolderLanes = await Promise.all(
  [
    { workspace: '.', paths: ['./components/examples/browser/fixture-support/'] },
    { workspace: '.', paths: ['components/examples/browser'] },
    { workspace: '.', paths: ['.'] },
    { workspace: 'components/examples', paths: ['./browser/fixture-support'] },
    { workspace: 'components/examples', paths: ['browser'] },
    { workspace: 'components/examples', paths: ['.'] },
  ].map((lane) => runLane(lane)),
);
const curatedLane = await runLane({
  workspace: 'components/examples',
  paths: ['browser/fixture-support/fixtures/curated-highlighter/artifacts.test.ts'],
});
const rootCuratedLane = await runLane({
  workspace: '.',
  paths: [
    'components/examples/browser/fixture-support/fixtures/curated-highlighter/artifacts.test.ts',
  ],
});
const curatedClassification = await runLane(
  {
    workspace: '.',
    paths: ['components/examples/browser/fixture-support'],
  },
  0,
  true,
);
const ordinaryClassification = await runLane(
  {
    workspace: 'components/examples',
    paths: ['src/components/card/card.test.ts'],
  },
  0,
  true,
);
const curatedFileClassifications = await Promise.all(
  [
    {
      workspace: '.',
      paths: [
        'components/examples/browser/fixture-support/fixtures/curated-highlighter/artifacts.test.ts',
      ],
    },
    {
      workspace: 'components/examples',
      paths: ['./browser/fixture-support/fixtures/curated-highlighter/artifacts.test.ts'],
    },
  ].map((lane) => runLane(lane, 0, true)),
);
const mixedCuratedLane = await runLane({
  workspace: 'components/examples',
  paths: [
    './browser/fixture-support/fixtures/curated-highlighter/artifacts.test.ts',
    './browser/fixture-support/scripts/server.test.ts',
  ],
});
const failingRootLane = await runLane({ workspace: '.', paths: ['a'] }, 1);
const failingFixtureLane = await runLane(
  { workspace: '.', paths: ['components/examples/browser/fixture-support/scripts/server.test.ts'] },
  1,
);
const ignoreDirectory = join(temporaryDirectory, 'selected');
mkdirSync(join(ignoreDirectory, 'curated-highlighter'), { recursive: true });
writeFileSync(
  join(ignoreDirectory, 'curated-highlighter', 'artifacts.test.ts'),
  "import { test } from 'bun:test'; test('curated', () => { throw new Error('must be excluded'); });\n",
);
writeFileSync(
  join(ignoreDirectory, 'ordinary.test.ts'),
  "import { test } from 'bun:test'; test('ordinary', () => {});\n",
);
const ignoredCurated = await runWithHangGuard(
  [
    process.execPath,
    join(repositoryRoot, 'scripts/bun-test.ts'),
    '--path-ignore-patterns=**/curated-highlighter/artifacts.test.ts',
    ignoreDirectory,
  ],
  { cwd: repositoryRoot },
);

// Exercise Bun's path matching itself. A bare "scripts/" also matches packages/other/scripts/.
const selectionRoot = join(temporaryDirectory, 'workspace');
mkdirSync(join(selectionRoot, 'scripts', 'chef'), { recursive: true });
mkdirSync(join(selectionRoot, 'packages', 'other', 'scripts'), { recursive: true });
for (const file of ['bun-test.ts', 'test-deadlines.ts']) {
  symlinkSync(join(repositoryRoot, 'scripts', file), join(selectionRoot, 'scripts', file));
}
for (const path of ['scripts/root', 'scripts/chef/local', 'packages/other/scripts/foreign']) {
  writeFileSync(
    join(selectionRoot, `${path}.test.ts`),
    `import {test} from 'bun:test'; test('${path}', () => {});\n`,
  );
}
const folderSelection = await runWithHangGuard(['bash', scriptPath], {
  cwd: selectionRoot,
  env: {
    PATH: environment['PATH'] ?? '',
    HOME: environment['HOME'] ?? '',
    RUNNER_TEMP: selectionRoot,
    UNIT_WORKSPACE: '.',
    UNIT_PATHS: 'scripts/ scripts/chef/',
    UNIT_CONFIG: '',
  },
});

describe('targeted-unit.sh', () => {
  test('explicit folders run their tests without matching another workspace’s scripts', () => {
    expect(folderSelection.exitCode, String(folderSelection.stderr)).toBe(0);
    const report = readFileSync(join(selectionRoot, 'ci-replay-junit-raw.xml'), 'utf8');
    expect(report).toContain('scripts/root');
    expect(report).toContain('scripts/chef/local');
    expect(report).not.toContain('packages/other/scripts/foreign');
  });

  test('the root lane runs from the root with the deadline, the JUnit reporter and the paths', () => {
    expect(rootLane.exitCode).toBe(0);
    const [call, ...rest] = testCalls(rootLane.calls);
    expect(rest).toEqual([]);
    expect(call?.directory).toBe(repositoryRoot);
    expectDeadline(call!);
    expect(call?.argumentsList).toContain('--reporter=junit');
    expect(reporterOutput(call!.argumentsList)).toBe(true);
    expect(call?.argumentsList.slice(-2)).toEqual(['./scripts/a.test.ts', './b']);
  });

  test('an isolated workspace lane runs in its workspace with the deadline, conditions and config', () => {
    const [call] = testCalls(workspaceLane.calls);
    expect(call?.directory).toBe(join(repositoryRoot, 'applications', 'playground'));
    expectDeadline(call!);
    expect(call?.argumentsList).toContain('--isolate');
    expect(call?.argumentsList).toContain('--config=./bunfig.ui.toml');
    expect(call?.argumentsList.join(' ')).toContain('--conditions browser --conditions svelte');
    expect(call?.argumentsList.at(-1)).toBe('./src/a.test.ts');
    expect(reporterOutput(call!.argumentsList)).toBe(true);
  });

  test('a workspace without isolation or config gets the deadline, conditions and paths only', () => {
    const [call] = testCalls(plainWorkspaceLane.calls);
    expect(call?.directory).toBe(join(repositoryRoot, 'packages', 'component-tooling'));
    expectDeadline(call!);
    expect(call?.argumentsList).not.toContain('--isolate');
    expect(call?.argumentsList.some((argument) => argument.startsWith('--config='))).toBe(false);
    expect(call?.argumentsList.join(' ')).toContain('--conditions browser --conditions svelte');
    expect(call?.argumentsList.at(-1)).toBe('./x.test.ts');
  });

  test('server tests resolve server-only exports under their declared conditions', () => {
    for (const lane of serverLanes) {
      expect(lane.exitCode).toBe(0);
      const [call] = testCalls(lane.calls) as [Call];
      expectDeadline(call);
      expect(call.argumentsList).not.toContain('--conditions');
      expect(call.argumentsList.at(-1)).toBe('./src/');
    }
  });

  test('the Bureau SDK lane runs without browser conditions, as its own test script does', () => {
    // Under the browser condition prettier resolves to its standalone build, which has no
    // `resolveConfig`, so scripts/generate.test.ts cannot load.
    const [call] = testCalls(bureauSdkLane.calls) as [Call];
    expect(call.directory).toBe(join(repositoryRoot, 'packages', 'bureau-sdk'));
    expectDeadline(call);
    expect(call.argumentsList).not.toContain('--conditions');
    expect(call.argumentsList.at(-1)).toBe('./scripts/generate.test.ts');
  });

  test('the Interborough host lane runs under the default config and the UI lane under the UI config', () => {
    const [host] = testCalls(hostLane.calls) as [Call];
    expectDeadline(host);
    expect(host.directory).toBe(join(repositoryRoot, 'applications', 'interborough'));
    expect(host.argumentsList.some((argument) => argument.startsWith('--config='))).toBe(false);
    expect(host.argumentsList).not.toContain('--conditions');

    const [ui] = testCalls(uiLane.calls) as [Call];
    expectDeadline(ui);
    expect(ui.argumentsList).toContain('--config=./bunfig.ui.toml');
    expect(ui.argumentsList.join(' ')).toContain('--conditions browser --conditions svelte');
  });

  test('the browser fixture lane prepares the manifest before running its selected root test', () => {
    const kinds = fixtureLane.calls.map((call) =>
      call.kind === 'test' ? 'test' : call.argumentsList[0]?.split('/').at(-1),
    );
    expect(kinds).toEqual(['prepare-manifest.ts', 'test']);
    const [call] = testCalls(fixtureLane.calls) as [Call];
    expect(call.directory).toBe(repositoryRoot);
    expectDeadline(call);
    for (const lane of [packageFixtureLane]) {
      const kinds = lane.calls.map((entry) =>
        entry.kind === 'test' ? 'test' : entry.argumentsList[0]?.split('/').at(-1),
      );
      expect(kinds).toEqual(['prepare-manifest.ts', 'test']);
    }
    for (const lane of fixtureFolderLanes) {
      const kinds = lane.calls.map((entry) =>
        entry.kind === 'test' ? 'test' : entry.argumentsList[0]?.split('/').at(-1),
      );
      expect(kinds).toEqual(['verify-curated-build.ts', 'prepare-manifest.ts', 'test']);
      expect(testCalls(lane.calls)[0]?.argumentsList).toContain(
        '--path-ignore-patterns=**/curated-highlighter/artifacts.test.ts',
      );
    }
    expect(testCalls(packageFixtureLane.calls)[0]?.directory).toBe(
      join(repositoryRoot, 'components/examples'),
    );
    expect(ordinaryExamplesLane.calls.map((entry) => entry.kind)).toEqual(['test']);
    expect(
      mixedCuratedLane.calls.map((entry) =>
        entry.kind === 'test' ? 'test' : entry.argumentsList[0]?.split('/').at(-1),
      ),
    ).toEqual(['verify-curated-build.ts', 'prepare-manifest.ts', 'test']);
    expect(
      curatedLane.calls.some((entry) =>
        entry.argumentsList[0]?.endsWith('verify-curated-build.ts'),
      ),
    ).toBe(true);
    expect(
      curatedLane.calls.some((entry) => entry.argumentsList[0]?.endsWith('prepare-manifest.ts')),
    ).toBe(false);
    expect(rootCuratedLane.calls.map((entry) => entry.argumentsList[0]?.split('/').at(-1))).toEqual(
      ['verify-curated-build.ts'],
    );
    expect(curatedClassification.output.trim()).toBe('curated=true');
    expect(ordinaryClassification.output.trim()).toBe('curated=false');
    expect(curatedClassification.calls).toEqual([]);
    expect(ordinaryClassification.calls).toEqual([]);
    for (const result of curatedFileClassifications) {
      expect(result.output.trim()).toBe('curated=true');
      expect(result.calls).toEqual([]);
    }
  });

  test('the lane logs the shared deadline for the hosted job log', () => {
    expect(rootLane.output).toContain(
      `::notice::targeted unit lane runs bun test ${TEST_TIMEOUT_ARGUMENT} through scripts/bun-test.ts`,
    );
  });

  test('a selected parent excludes curated artifacts from the ordinary Bun invocation', () => {
    expect(ignoredCurated.exitCode).toBe(0);
    expect(String(ignoredCurated.stderr)).toContain('ordinary');
    expect(String(ignoredCurated.stderr)).not.toContain('must be excluded');
  });

  test('a failing test run fails the lane and skips the fixture verification', () => {
    expect(failingRootLane.exitCode).not.toBe(0);
    expect(failingFixtureLane.exitCode).not.toBe(0);
    expect(
      failingFixtureLane.calls.some((call) =>
        call.argumentsList[0]?.endsWith('verify-curated-build.ts'),
      ),
    ).toBe(false);
  });
});
