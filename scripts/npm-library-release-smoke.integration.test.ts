/**
 * Runs the release verifier's registry smoke for `@lostgradient/workerd-testing`, as written in
 * `cinder-npm-release.yml`, against fixture installs: one shaped like the published package, whose
 * root export imports `bun:test`, and one missing an entry point. The smoke must pass the first and
 * fail the second.
 *
 * The installs are built under the repository's ignored `tmp/`.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { spawnWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';
import { registrySmokeRuntimeOf } from './registry-smoke-runtime.ts';

const repositoryRoot = join(import.meta.dir, '..');
const packageName = '@lostgradient/workerd-testing';
const roots: string[] = [];

const releaseCheck = Bun.YAML.parse(
  await Bun.file(join(repositoryRoot, '.github/workflows/release-check.yml')).text(),
) as { jobs: { 'release-check': { steps: { id?: string; run?: string }[] } } };
const serialStep = releaseCheck.jobs['release-check'].steps.find((step) => step.id === 'check');
if (!serialStep?.run) throw new Error('Missing serial check');
const source = 'a'.repeat(40);
const script = `GITHUB_OUTPUT="$(mktemp)"
trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
git() { echo "$CHECKOUT"; }
bun() { test "$*" = "run release:check" && test "$RESULT" = success; }
${serialStep.run}`;
for (const [checkout, result, expected] of [
  [source, 'success', true],
  [source, 'failure', false],
  ['b'.repeat(40), 'success', false],
] as const) {
  const child = spawnWithHangGuard(['bash', '-eo', 'pipefail', '-c', script], {
    env: { ...rootScriptEnvironment(), CHECKOUT: checkout, RESULT: result, GITHUB_SHA: source },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [output, error, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  test(`serial release evidence with checkout ${checkout} and result ${result}`, () => {
    expect(exitCode === 0, error).toBe(expected);
    expect(output.trim()).toBe(expected ? `sha=${source}` : '');
  });
}

const workflow = Bun.YAML.parse(
  await Bun.file(join(repositoryRoot, '.github/workflows/cinder-npm-release.yml')).text(),
) as { jobs: { verify: { steps: { run?: string }[] } } };
const verify = workflow.jobs.verify.steps.find((step) =>
  step.run?.includes('npm audit signatures'),
);
const smoke = new RegExp(
  `"\\$NPM_NAME" == '${packageName.replace('/', '\\/')}' \\]\\]; then\\n([\\s\\S]*?)(?=\\n\\s*(?:elif|else)\\b)`,
).exec(verify?.run ?? '')?.[1];
const smokeEval = /smoke_eval\(\) \{[\s\S]*?\n\}\n/u.exec(verify?.run ?? '')?.[0];

function consumer(entry: string): string {
  const parent = join(repositoryRoot, 'tmp');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'release-smoke-'));
  roots.push(root);
  const installed = join(root, 'node_modules', packageName);
  mkdirSync(installed, { recursive: true });
  writeFileSync(
    join(installed, 'package.json'),
    JSON.stringify({ name: packageName, type: 'module', exports: { '.': './index.js' } }),
  );
  writeFileSync(join(installed, 'index.js'), entry);
  writeFileSync(join(root, 'package.json'), '{"private":true,"type":"module"}\n');
  return root;
}

async function runSmoke(root: string): Promise<number> {
  const child = spawnWithHangGuard(
    [
      'bash',
      '-c',
      `smoke_runtime=${registrySmokeRuntimeOf(repositoryRoot, packageName)}\n${smokeEval ?? ''}\n${smoke ?? 'exit 99'}`,
    ],
    {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, NPM_NAME: packageName },
    },
  );
  const [, , exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return exitCode;
}

// The smoke runs are the behavior under test, so they run once at module scope, off Bun's per-test
// clock; the tests below assert on the settled results.
const complete = await runSmoke(
  consumer(`import { test } from 'bun:test';
void test;
export function startWorker() {}
export function withWorker() {}
export function runSuiteInWorkerd() {}
`),
);
const missingEntry = await runSmoke(
  consumer(`import { test } from 'bun:test';
void test;
export function startWorker() {}
export function withWorker() {}
`),
);

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('the workflow has a registry smoke for workerd-testing', () => {
  expect(smoke).toBeDefined();
});

test('the smoke loads a package whose root export imports bun:test', () => {
  expect(complete).toBe(0);
});

test('the smoke fails a package missing one of its entry points', () => {
  expect(missingEntry).not.toBe(0);
});

// The consumer install runs the release's own shell against a fake `npm`, so the retry policy is
// observed rather than read: it waits out registry propagation and nothing else.
const installLoop = /until npm install[\s\S]*?\n\s*done\n\s*cat install\.log\n/u.exec(
  verify?.run ?? '',
)?.[0];

async function runInstallLoop(
  failures: string[],
  deadline: string,
): Promise<{ exitCode: number; calls: number }> {
  const parent = join(repositoryRoot, 'tmp');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'release-install-'));
  roots.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const counter = join(root, 'calls');
  writeFileSync(counter, '0');
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/bash
calls=$(( $(cat "${counter}") + 1 ))
echo "$calls" > "${counter}"
failures=(${failures.map((line) => `'${line}'`).join(' ')})
if (( calls <= \${#failures[@]} )); then
  echo "\${failures[calls-1]}" >&2
  exit 1
fi
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  const child = spawnWithHangGuard(
    ['bash', '-c', `deadline=${deadline}\n${installLoop ?? 'exit 99'}`],
    {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        PATH: `${bin}:${rootScriptEnvironment()['PATH'] ?? ''}`,
        package: 'x@1.0.0',
      },
    },
  );
  const [, , exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, calls: Number(await Bun.file(counter).text()) };
}

const farDeadline = '$((SECONDS + 900))';
const propagating = await runInstallLoop(
  ['npm error code E404', 'npm error notarget No matching version found for x@1.0.0.'],
  farDeadline,
);
const unrelated = await runInstallLoop(['npm error code EACCES'], farDeadline);
const expired = await runInstallLoop(['npm error code E404', 'npm error code E404'], '0');

test('the consumer install retries E404 and no-matching-version until the registry serves it', () => {
  expect(installLoop).toBeDefined();
  expect(propagating).toEqual({ exitCode: 0, calls: 3 });
});

test('the consumer install fails at once on any other error', () => {
  expect(unrelated).toEqual({ exitCode: 1, calls: 1 });
});

test('the consumer install stops retrying at the deadline', () => {
  expect(expired).toEqual({ exitCode: 1, calls: 1 });
});
