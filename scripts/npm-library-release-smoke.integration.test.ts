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

const repositoryRoot = join(import.meta.dir, '..');
const packageName = '@lostgradient/workerd-testing';
const roots: string[] = [];

const workflow = Bun.YAML.parse(
  await Bun.file(join(repositoryRoot, '.github/workflows/cinder-npm-release.yml')).text(),
) as { jobs: { verify: { steps: { run?: string }[] } } };
const verify = workflow.jobs.verify.steps.find((step) =>
  step.run?.includes('npm audit signatures'),
);
const smoke = new RegExp(
  `"\\$NPM_NAME" == '${packageName.replace('/', '\\/')}' \\]\\]; then\\n([\\s\\S]*?)(?=\\n\\s*(?:elif|else)\\b)`,
).exec(verify?.run ?? '')?.[1];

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
  const child = spawnWithHangGuard(['bash', '-c', smoke ?? 'exit 99'], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NPM_NAME: packageName },
  });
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
