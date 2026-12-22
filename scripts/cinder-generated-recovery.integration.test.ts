import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { publishedBrowserBuildDirectory } from '../applications/interborough/src/host/build-info.ts';
import {
  CINDER_GENERATED_OUTPUTS,
  TOKENS_GENERATED_OUTPUTS,
} from '../components/core/scripts/ensure-cinder-generated.ts';
import { HangGuardProgress, runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { outcomeOf, rethrow } from './module-scope-scenario.test-support.ts';

// Cinder's generated files are not tracked, so a fresh checkout has none. Interborough's build
// entry calls token preparation without Turbo. It must build both graphs without generating the
// component catalog. Browser shards usually reach the build through Turbo instead.
//
// Full catalog recovery is covered separately by the Cinder recovery tests; the root consumer test
// checks the Turbo dependencies for paths that consume it.
//
// The scenario runs in an isolated detached worktree of HEAD, never the shared checkout: another
// test, a parallel Turbo task or another session reads the real files, and deleting them under it
// would be a flake. The worktree has no generated files (they are untracked), which is the fresh
// checkout under test. Install its own workspace links so imports resolve to the tokens generated
// in this checkout, even when the parent checkout has never generated anything.

const root = join(import.meta.dir, '..');
const progress = new HangGuardProgress();

async function run(command: string[], cwd: string): Promise<{ code: number; output: string }> {
  const child = await runWithHangGuard(command, { cwd, progress, outputIsProgress: true });
  progress.progressed();
  return { code: child.exitCode ?? 1, output: child.stdout.toString() + child.stderr.toString() };
}

let setup: { code: number; output: string } | undefined;
let freshMissing: string[] = [];
let buildResult: { code: number; output: string; missing: string[]; built: boolean } | undefined;

async function verifyRecovery(): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), 'corvidae-recovery-'));
  const copy = join(scratch, 'checkout');
  const cinder = join(copy, 'components/core');
  const tokens = join(copy, 'components/tokens');
  const missing = () => [
    ...TOKENS_GENERATED_OUTPUTS.filter((output) => !existsSync(join(tokens, output))),
    ...CINDER_GENERATED_OUTPUTS.filter((output) => !existsSync(join(cinder, output))),
  ];
  try {
    const added = await run(['git', 'worktree', 'add', '--detach', copy, 'HEAD'], root);
    if (added.code !== 0) return void (setup = added);
    setup = await run([process.execPath, 'install', '--frozen-lockfile'], copy);
    if (setup.code !== 0) return;
    // Fresh checkout: nothing generated yet.
    freshMissing = missing();
    const output = join(scratch, 'build');
    const build = await run(
      ['env', 'INTERBOROUGH_STARTUP_PROFILE=1', 'bun', 'scripts/build.ts', '--outdir', output],
      join(copy, 'applications/interborough'),
    );
    const published = publishedBrowserBuildDirectory(output);
    buildResult = {
      ...build,
      missing: missing(),
      built:
        published !== undefined &&
        existsSync(join(published, 'documents/current.json')) &&
        existsSync(join(published, 'private/current.json')),
    };
  } finally {
    await run(['git', 'worktree', 'remove', '--force', copy], root);
    await rm(scratch, { recursive: true, force: true });
  }
}

const scenario = await outcomeOf(verifyRecovery, undefined, progress);

test('the isolated checkout is created with no generated files', () => {
  rethrow(scenario);
  expect(setup?.code, setup?.output).toBe(0);
  // The copy starts as a fresh checkout: every generated file is absent.
  expect(freshMissing).toEqual([...TOKENS_GENERATED_OUTPUTS, ...CINDER_GENERATED_OUTPUTS]);
});

test("Interborough's build entry generates only tokens and builds both document graphs", () => {
  rethrow(scenario);
  expect(buildResult?.code, buildResult?.output).toBe(0);
  expect(buildResult?.built).toBe(true);
  expect(buildResult?.missing).toEqual(CINDER_GENERATED_OUTPUTS);
});
